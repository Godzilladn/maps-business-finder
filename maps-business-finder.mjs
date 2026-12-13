#!/usr/bin/env node
// maps-business-finder: pull real businesses from Google Maps, server-side.
// One file, no dependencies. Needs Node 18 or newer (built-in fetch).
// MIT License, see LICENSE.
//
// Google's map search RPC (/search?tbm=map) returns full place records (name,
// website, phone, rating, category, address, coordinates) to a plain request.
// No API key, no login, no browser.
//
// Three ways to search:
//   1. Plain:        one search per line, Google localises from the words.
//                    One search stops near 200 results.
//   2. Grid sweep:   --area "Phoenix, Arizona" splits the area into tiles, and
//                    each tile gets its own ~200, so a bigger grid finds more.
//   3. City by city: --area "Arizona" --by-city runs each search in each of the
//                    area's largest cities (found on OpenStreetMap).
//
// Caveats:
//   * Undocumented internal endpoint: Google can change it without notice.
//   * Rate limited per IP. A few searches at a time is fine; thousands an hour
//     will get blocked. When blocked, wait a minute and use a smaller grid.
//
// Usage (CLI):
//   node maps-business-finder.mjs "dentists in Miami"
//   node maps-business-finder.mjs "dentists in Miami" "dentists in Miami Beach" --format csv --out miami.csv
//   node maps-business-finder.mjs "roofing contractors" --area "Phoenix, Arizona"
//   node maps-business-finder.mjs "roofing contractors" --area "Arizona" --by-city --cities 15
//   node maps-business-finder.mjs --file queries.txt --only-websites --format ndjson
//
// Usage (import):
//   import { run, searchGoogleMaps } from "./maps-business-finder.mjs";
//   const res = await run({ queries: ["dentists in Miami"] });
//   console.log(res.count, res.businesses[0]);

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

// ---------------------------------------------------------------------------
// Google Maps
// ---------------------------------------------------------------------------

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// Field selector. The leading block is the viewport (diameter in metres, then
// lng/lat), then paging (7i per page, 8i offset), then the blocks that ask for
// the full place record on each result. A malformed selector returns a 5 KB
// stub with no places rather than an error, so do not edit this by hand.
const SEARCH_PB =
  "!4m12!1m3!1d{d}!2d{lng}!3d{lat}" +
  "!2m3!1f0!2f0!3f0!3m2!1i1024!2i768!4f13.1" +
  "!7i{pp}!8i{off}!10b1" +
  "!12m6!1m1!18b1!2m1!20e3!6m1!114b1" +
  "!17m1!3e1" +
  "!20m57!2m2!1i203!2i100!3m2!2i4!5b1" +
  "!6m6!1m2!1i86!2i86!1m2!1i408!2i240" +
  "!7m33!1m3!1e1!2b0!3e3!1m3!1e2!2b1!3e2!1m3!1e2!2b0!3e3" +
  "!1m3!1e8!2b0!3e3!1m3!1e10!2b0!3e3!1m3!1e10!2b1!3e2" +
  "!1m3!1e10!2b0!3e4!1m3!1e9!2b1!3e2!2b1!9b0" +
  "!15m8!1m7!1m2!1m1!1e2!2m2!1i195!2i195!3i20";

// Whole-earth viewport: Google localises from the query text itself.
const EARTH = { d: 25000000.0, lat: 0.0, lng: 0.0 };
const PER_PAGE = 20;

/** Google stops paging one search at roughly 200 results, per viewport. */
export const MAX_PER_QUERY = 200;
/** Largest grid side: 8x8 = 64 tiles = 640 requests. */
export const MAX_GRID = 8;
const TARGET_TILE_KM = 45;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function buildUrl(query, offset, language, vp = EARTH) {
  const pb = SEARCH_PB
    .replace("{d}", String(vp.d)).replace("{lat}", String(vp.lat)).replace("{lng}", String(vp.lng))
    .replace("{pp}", String(PER_PAGE)).replace("{off}", String(offset));
  return (
    "https://www.google.com/search?tbm=map&authuser=0&hl=" + encodeURIComponent(language) + "&gl=us" +
    "&q=" + encodeURIComponent(query) +
    // "!" must survive encoding: it is the pb field separator.
    "&pb=" + encodeURIComponent(pb).replace(/%21/g, "!")
  );
}

/** Google prefixes its RPC payloads with an anti-JSON-hijacking guard. */
function stripGuard(text) {
  return text.startsWith(")]}'") ? text.slice(text.indexOf("\n") + 1) : text;
}

const at = (a, i) => (Array.isArray(a) && a.length > i ? a[i] : null);
const str = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Field positions confirmed by probing a live response. */
function parsePlace(d) {
  const name = str(at(d, 11));
  if (!name) return null;

  // [0] is the full tracking URL, [1] the bare domain. Keep the real URL but
  // drop the marketing query string.
  const siteArr = at(d, 7);
  let website = str(at(siteArr, 0));
  if (website) {
    try {
      const u = new URL(website);
      website = u.origin + (u.pathname === "/" ? "" : u.pathname);
    } catch { website = null; }
  }
  if (!website) {
    const bare = str(at(siteArr, 1));
    website = bare ? "https://" + bare.replace(/^https?:\/\//, "") : null;
  }

  const addrParts = at(d, 2);
  const geo = at(d, 9);
  const fid = str(at(d, 10)) || "";
  const rating = at(at(d, 4), 7);

  return {
    name,
    website,
    domain: website ? hostOf(website) : null,
    phone: str(at(at(at(d, 178), 0), 0)),
    address: str(at(d, 39)) || str(at(addrParts, 0)),
    city: str(at(addrParts, 1)),
    category: str(at(at(d, 13), 0)),
    rating: typeof rating === "number" ? rating : null,
    lat: typeof at(geo, 2) === "number" ? at(geo, 2) : null,
    lon: typeof at(geo, 3) === "number" ? at(geo, 3) : null,
    fid,
    mapsUrl: fid ? `https://www.google.com/maps/place/data=!4m2!3m1!1s${fid}` : null,
  };
}

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return null; }
}

/** One page of results, or null when Google refused (rate limit or changed shape). */
async function fetchPage(query, offset, language, vp = EARTH) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), 30000);
  try {
    const r = await fetch(buildUrl(query, offset, language, vp), {
      signal: c.signal,
      headers: { "user-agent": BROWSER_UA, "accept-language": "en-US,en;q=0.9" },
    });
    if (!r.ok) return null;
    let jd;
    try { jd = JSON.parse(stripGuard(await r.text())); } catch { return null; }

    // Results live at jd[0][1]; each entry carries its place record at [14].
    const entries = at(at(jd, 0), 1);
    if (!Array.isArray(entries)) return null;

    const out = [];
    for (const e of entries) {
      const rec = at(e, 14);
      if (!Array.isArray(rec)) continue; // slot 0 is page metadata
      const p = parsePlace(rec);
      if (p) out.push(p);
    }
    return out;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

const keyOf = (p) => (p.fid || p.website || p.name).toLowerCase();

/** Pick a grid side from the size of the area, aiming at ~45 km tiles. */
export function gridForBox(box) {
  const km = Math.max((box.north - box.south) * 111, (box.east - box.west) * 92);
  return Math.max(2, Math.min(MAX_GRID, Math.round(km / TARGET_TILE_KM)));
}

/** One search, paging until `limit` or until results run out (max ~200). */
export async function searchGoogleMaps(query, { limit = MAX_PER_QUERY, language = "en" } = {}) {
  const q = String(query || "").trim();
  if (!q) return { ok: false, places: [], note: 'Enter what to search for, e.g. "dentists in Miami".' };

  const seen = new Set();
  const places = [];
  let pages = 0;

  for (let offset = 0; offset < Math.min(limit, MAX_PER_QUERY); offset += PER_PAGE) {
    const page = await fetchPage(q, offset, language);
    if (page === null) {
      if (offset === 0) {
        return { ok: false, places: [], note: "Google did not return results, most likely a rate limit. Wait a minute and try again." };
      }
      break;
    }
    pages++;
    if (!page.length) break;
    for (const p of page) {
      const k = keyOf(p);
      if (seen.has(k)) continue;
      seen.add(k);
      places.push(p);
    }
    if (places.length >= limit) break;
    await sleep(400); // space the pages out
  }

  const trimmed = places.slice(0, limit);
  const withSite = trimmed.filter((p) => p.website).length;
  return {
    ok: true,
    places: trimmed,
    note: trimmed.length
      ? `${trimmed.length} from Google Maps, ${withSite} with a website (${pages} page${pages === 1 ? "" : "s"}).`
      : `Google returned nothing for "${q}". Phrase it as "<business type> in <city>".`,
  };
}

/** Run `fn` over `items` with at most `n` in flight. */
async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      for (;;) {
        const i = next++;
        if (i >= items.length) return;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}

/**
 * Sweep one search across a grid of map viewports. The ~200 ceiling is per
 * viewport, so each tile gets its own allowance.
 */
export async function sweepArea(query, bbox, { grid = 3, language = "en", concurrency = 6, deadline = Infinity, onProgress } = {}) {
  const n = Math.max(1, Math.min(MAX_GRID, grid));
  const latStep = (bbox.north - bbox.south) / n;
  const lngStep = (bbox.east - bbox.west) / n;
  // Cover a tile plus a margin so nothing falls between two tiles.
  const diameter = Math.max(4000, latStep * 111000 * 1.4);

  const tasks = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const vp = { d: diameter, lat: bbox.south + latStep * (i + 0.5), lng: bbox.west + lngStep * (j + 0.5) };
      for (let offset = 0; offset < MAX_PER_QUERY; offset += PER_PAGE) tasks.push({ vp, offset });
    }
  }

  let failures = 0, ranOut = false, done = 0;
  const pages = await pool(tasks, concurrency, async (t) => {
    if (Date.now() > deadline) { ranOut = true; return null; }
    const p = await fetchPage(query, t.offset, language, t.vp);
    if (p === null) failures++;
    done++;
    if (onProgress && done % 20 === 0) onProgress({ stage: "grid", done, total: tasks.length, label: query });
    return p;
  });

  const seen = new Set();
  const places = [];
  for (const page of pages) {
    if (!page) continue;
    for (const p of page) {
      const k = keyOf(p);
      if (seen.has(k)) continue;
      seen.add(k);
      places.push(p);
    }
  }

  return {
    places,
    tiles: n * n,
    requests: tasks.length,
    ranOut,
    tileKm: Math.round(diameter / 1000 / 1.4),
    // More than half the requests failing means Google shut the door.
    blocked: failures > tasks.length / 2,
  };
}

// ---------------------------------------------------------------------------
// OpenStreetMap: place lookup (for --area) and cities in an area (--by-city)
// ---------------------------------------------------------------------------

const NOMINATIM = "https://nominatim.openstreetmap.org";
const OVERPASS_MIRRORS = [
  "https://overpass-api.de/api/interpreter",
  "https://z.overpass-api.de/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
];
// Nominatim's policy asks for an identifying user agent. Set
// MAPS_FINDER_CONTACT (an email or URL) to add your own contact to it.
const OSM_UA = {
  "user-agent": "maps-business-finder/1.0" + (process.env.MAPS_FINDER_CONTACT ? ` (${process.env.MAPS_FINDER_CONTACT})` : ""),
};

async function jget(url, ms = 30000) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  try {
    const r = await fetch(url, { signal: c.signal, headers: OSM_UA });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

async function overpass(query, budgetMs = 180000) {
  const deadline = Date.now() + budgetMs;
  // Two passes: a busy mirror has often freed a slot by the second round.
  for (const url of [...OVERPASS_MIRRORS, ...OVERPASS_MIRRORS]) {
    if (Date.now() > deadline) break;
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), Math.min(60000, deadline - Date.now()));
    try {
      const r = await fetch(url, {
        method: "POST",
        signal: c.signal,
        headers: { ...OSM_UA, "content-type": "application/x-www-form-urlencoded" },
        body: "data=" + encodeURIComponent(query),
      });
      if (r.ok) {
        const data = await r.json();
        if (data?.elements) return data;
      }
    } catch { /* timed out or dropped: try the next mirror */ } finally {
      clearTimeout(t);
    }
  }
  return null;
}

/** Forms of a typed place worth trying, in order ("Illinois,UnitedStates" -> "Illinois, United States" -> "Illinois"). */
function placeVariants(raw) {
  const typed = String(raw || "").trim().replace(/\s+/g, " ");
  if (!typed) return [];
  const spaced = typed.replace(/\s*,\s*/g, ", ");
  const decamel = spaced.replace(/([a-z])([A-Z])/g, "$1 $2");
  const head = spaced.split(",")[0].trim();
  return [...new Set([typed, spaced, decamel, head])].filter(Boolean);
}

/** Resolve a place name to its bounding box (and OSM area id when it has borders). */
export async function geocode(place) {
  let r;
  const variants = placeVariants(place);
  for (let i = 0; i < variants.length; i++) {
    if (i > 0) await sleep(1100); // Nominatim allows one request a second
    const rows = await jget(`${NOMINATIM}/search?q=${encodeURIComponent(variants[i])}&format=json&limit=1&extratags=1`, 20000);
    if (rows?.[0]) { r = rows[0]; break; }
  }
  if (!r) return null;
  // Nominatim gives [south, north, west, east].
  const [s, n, w, e] = r.boundingbox.map(Number);
  if (![s, n, w, e].every(Number.isFinite)) return null;
  return {
    name: r.display_name,
    lat: Number(r.lat),
    lon: Number(r.lon),
    box: { south: s, west: w, north: n, east: e },
    // Overpass numbers areas from relations by adding 3600000000.
    areaId: r.osm_type === "relation" && r.osm_id ? 3600000000 + Number(r.osm_id) : null,
  };
}

/** The largest cities and towns inside an area, by population. */
export async function citiesInArea(box, { limit = 12, minPopulation = 10000, areaId = null } = {}) {
  const bbox = `${box.south},${box.west},${box.north},${box.east}`;
  // By real borders when known: a country's rectangle spills into its neighbours.
  const q = areaId
    ? `[out:json][timeout:90];area(${areaId})->.a;node["place"~"^(city|town)$"]["population"](area.a);out body 400;`
    : `[out:json][timeout:60];(node["place"~"^(city|town)$"]["population"](${bbox}););out body 400;`;
  const data = await overpass(q);
  if (!data?.elements) return [];

  const seen = new Set();
  const out = [];
  for (const el of data.elements) {
    const name = el.tags?.name?.trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    const population = Number(String(el.tags?.population ?? "").replace(/[^\d]/g, "")) || 0;
    if (population < minPopulation) continue;
    seen.add(name.toLowerCase());
    out.push({ name, population });
  }
  return out.sort((a, b) => b.population - a.population).slice(0, limit);
}

// ---------------------------------------------------------------------------
// The whole job
// ---------------------------------------------------------------------------

/**
 * Run a search the same three ways the dashboard does.
 *
 * @param {object} o
 * @param {string[]} o.queries       one search per entry, e.g. "dentists in Miami"
 * @param {string}  [o.area]         sweep this area (grid, or city by city)
 * @param {boolean} [o.byCity]       with area: cover it city by city
 * @param {number}  [o.grid]         with area: grid side 1-8, 0 = sized to the area
 * @param {number}  [o.cities]       with byCity: how many cities (3-50, default 12)
 * @param {string}  [o.language]     Google UI language, default "en"
 * @param {number}  [o.concurrency]  grid requests in flight, default 6
 * @param {number}  [o.budgetSec]    stop after this many seconds and keep what was found
 * @param {boolean} [o.onlyWebsites] keep only businesses with a website
 * @param {(p:object)=>void} [o.onProgress]
 */
export async function run(o) {
  const queries = [...new Set((o.queries || []).map((s) => String(s).trim()).filter(Boolean))];
  if (!queries.length) return { ok: false, note: "Nothing to search for.", count: 0, businesses: [] };

  const language = o.language || "en";
  const deadline = o.budgetSec ? Date.now() + o.budgetSec * 1000 : Infinity;
  const progress = o.onProgress || (() => {});
  const seen = new Set();
  const places = [];
  const perQuery = [];
  let note = "", sweep = null, blocked = false, ranOut = false;

  const add = (list) => {
    let fresh = 0;
    for (const p of list) {
      const k = keyOf(p);
      if (seen.has(k)) continue;
      seen.add(k);
      places.push(p);
      fresh++;
    }
    return fresh;
  };

  if (o.area && o.byCity) {
    progress({ stage: "locate", label: o.area });
    const geo = await geocode(o.area);
    if (!geo) return { ok: false, note: `Could not find "${o.area}" on the map.`, count: 0, businesses: [] };
    const maxCities = Math.max(3, Math.min(50, o.cities || 12));
    const cities = await citiesInArea(geo.box, { limit: maxCities, areaId: geo.areaId });
    if (!cities.length) {
      return { ok: false, note: `No cities found inside ${geo.name.split(",")[0]}. Try the grid sweep instead.`, count: 0, businesses: [] };
    }
    let covered = 0;
    outer: for (const c of cities) {
      for (const q of queries) {
        if (Date.now() > deadline) { ranOut = true; break outer; }
        const search = `${q} in ${c.name}`;
        progress({ stage: "city", done: covered, total: cities.length, label: search });
        const r = await searchGoogleMaps(search, { language });
        if (!r.ok) blocked = true;
        perQuery.push({ query: search, found: r.places.length, fresh: add(r.places) });
      }
      covered++;
    }
    sweep = { mode: "by-city", area: geo.name, cities: cities.map((c) => c.name), covered };
    note = `${places.length} unique businesses across ${covered} of ${cities.length} cities in ${geo.name.split(",")[0]}.`;
  } else if (o.area) {
    progress({ stage: "locate", label: o.area });
    const geo = await geocode(o.area);
    if (!geo) return { ok: false, note: `Could not find "${o.area}" on the map.`, count: 0, businesses: [] };
    const grid = Math.max(0, Math.min(MAX_GRID, o.grid || 0)) || gridForBox(geo.box);
    let requests = 0, tileKm = 0;
    for (const q of queries) {
      if (Date.now() > deadline) { ranOut = true; break; }
      progress({ stage: "grid", done: 0, total: grid * grid * 10, label: `${q} · ${grid}x${grid} tiles` });
      const r = await sweepArea(q, geo.box, { grid, language, concurrency: o.concurrency || 6, deadline, onProgress: progress });
      requests += r.requests; tileKm = r.tileKm;
      if (r.blocked) blocked = true;
      if (r.ranOut) ranOut = true;
      perQuery.push({ query: q, found: r.places.length, fresh: add(r.places) });
    }
    sweep = { mode: "grid", area: geo.name, grid, tiles: grid * grid, tileKm, requests };
    note = `${places.length} unique businesses, ${grid}x${grid} grid of ~${tileKm} km tiles across ${geo.name.split(",")[0]} (${requests} requests).`;
  } else {
    for (const q of queries) {
      if (Date.now() > deadline) { ranOut = true; break; }
      progress({ stage: "search", done: perQuery.length, total: queries.length, label: q });
      const r = await searchGoogleMaps(q, { language });
      if (!r.ok) blocked = true;
      perQuery.push({ query: q, found: r.places.length, fresh: add(r.places) });
      if (perQuery.length < queries.length) await sleep(800);
    }
    note = `${places.length} unique businesses from ${perQuery.length} search${perQuery.length === 1 ? "" : "es"}.`;
  }

  const businesses = o.onlyWebsites ? places.filter((p) => p.website) : places;
  const withWebsite = places.filter((p) => p.website).length;
  if (blocked) note += " Google refused some requests (rate limit): wait a minute and run again, or use a smaller grid.";
  if (ranOut) note += " Stopped on the time budget before finishing.";

  return {
    ok: places.length > 0 || !blocked,
    note: `${note} ${withWebsite} with a website.`,
    count: businesses.length,
    withWebsite,
    perQuery,
    sweep,
    businesses,
  };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const FIELDS = ["name", "website", "domain", "phone", "address", "city", "category", "rating", "lat", "lon", "mapsUrl"];

function toCsv(rows) {
  const cell = (v) => {
    const s = v == null ? "" : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [FIELDS.join(","), ...rows.map((r) => FIELDS.map((f) => cell(r[f])).join(","))].join("\n") + "\n";
}

const HELP = `maps-business-finder: real businesses from Google Maps, no API key.

  node maps-business-finder.mjs "<search>" ["<search>" ...] [options]

Searches
  "<search>"            e.g. "dentists in Miami" (several allowed)
  --file <path>         read searches from a file, one per line

Area (optional)
  --area "<place>"      sweep this place in tiles, e.g. "Phoenix, Arizona"
  --grid <1-8>          tiles per side (default: sized to the area)
  --by-city             with --area: run each search in the area's largest cities
  --cities <n>          with --by-city: how many cities (default 12, max 50)

Output
  --format json|csv|ndjson   default json (full result with notes)
  --out <path>               write to a file instead of stdout
  --only-websites            keep only businesses that have a website

Other
  --lang <code>         Google language, default en
  --concurrency <n>     grid requests in flight, default 6
  --budget <seconds>    stop after this long and keep what was found
  --quiet               no progress on stderr

Progress goes to stderr, results to stdout (or --out). Exit code 1 if nothing was found.`;

function parseArgs(argv) {
  const o = { queries: [], format: "json" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    switch (a) {
      case "-h": case "--help": o.help = true; break;
      case "--file": o.queries.push(...readFileSync(val(), "utf8").split(/\r?\n/)); break;
      case "--area": o.area = val(); break;
      case "--grid": o.grid = Number(val()); break;
      case "--by-city": o.byCity = true; break;
      case "--cities": o.cities = Number(val()); break;
      case "--format": o.format = val(); break;
      case "--out": o.out = val(); break;
      case "--only-websites": o.onlyWebsites = true; break;
      case "--lang": o.language = val(); break;
      case "--concurrency": o.concurrency = Number(val()); break;
      case "--budget": o.budgetSec = Number(val()); break;
      case "--quiet": o.quiet = true; break;
      default:
        if (a.startsWith("--")) throw new Error(`Unknown option ${a}`);
        o.queries.push(a);
    }
  }
  return o;
}

async function main() {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) {
    console.error(e.message + "\n\n" + HELP);
    process.exit(2);
  }
  if (o.help || !o.queries.some((q) => q.trim())) {
    console.error(HELP);
    process.exit(o.help ? 0 : 2);
  }
  if (!["json", "csv", "ndjson"].includes(o.format)) {
    console.error(`--format must be json, csv or ndjson`);
    process.exit(2);
  }

  const res = await run({
    ...o,
    onProgress: o.quiet ? undefined : (p) =>
      console.error(`[${p.stage}]${p.total ? ` ${p.done}/${p.total}` : ""} ${p.label || ""}`),
  });

  const text =
    o.format === "csv" ? toCsv(res.businesses)
    : o.format === "ndjson" ? res.businesses.map((b) => JSON.stringify(b)).join("\n") + (res.businesses.length ? "\n" : "")
    : JSON.stringify(res, null, 2) + "\n";

  if (o.out) writeFileSync(o.out, text);
  else process.stdout.write(text);

  if (!o.quiet) console.error(res.note + (o.out ? ` Saved to ${o.out}.` : ""));
  process.exit(res.count > 0 ? 0 : 1);
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) main();
