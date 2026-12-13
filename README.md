# maps-business-finder

Find real businesses on Google Maps from the command line: name, website, phone, address, category, rating and coordinates.

- **No API key.** No Google Cloud account, no billing.
- **No browser.** No Puppeteer, no Playwright, no Chrome.
- **No dependencies.** One file, plain Node 18 or newer.
- **Past the 200 limit.** Google stops one search near 200 results. The tool can split an area into tiles or search city by city, and each tile or city gets its own 200.

[![Grid sweep: 297 roofing businesses from one city. Click to watch the full 4-minute tutorial.](docs/preview.gif)](docs/tutorial.mp4)

**[Watch the 4-minute video tutorial](docs/tutorial.mp4)**: install, the three search modes, the options, using it from code, and letting an AI agent run it.

```bash
node maps-business-finder.mjs "coffee roasters in Portland" --format csv --out portland.csv
```

| name | category | rating | domain | city |
|---|---|---|---|---|
| Sterling Coffee Roasters | Coffee shop | 4.8 | sterling.coffee | Portland, OR 97209 |
| Portland Coffee Roasters | Coffee shop | 4.5 | portlandcoffeeroasters.com | Portland, OR 97214 |
| Cunningham Coffee Roasters | Coffee roastery | | cunninghamcoffeeroasters.com | Portland, OR 97215 |
| Coava Coffee Roasters | Coffee shop | 4.6 | coavacoffee.com | Portland, OR 97214 |
| Roseline Coffee Cafe & Roastery | Coffee shop | 4.7 | roselinecoffee.com | Portland, OR 97232 |

The real output also has `website`, `phone`, `address`, `lat`, `lon` and a Google Maps link for every row.

## Install

You need [Node.js](https://nodejs.org) 18 or newer. Nothing else.

```bash
git clone https://github.com/Ahmedgodasaber/maps-business-finder.git
cd maps-business-finder
node maps-business-finder.mjs --help
```

Or download just [`maps-business-finder.mjs`](maps-business-finder.mjs) and run it.

## Usage

```bash
node maps-business-finder.mjs "<business type> in <place>" [more searches...] [options]
```

### Three ways to search

**1. Plain search.** Google works out the place from your words. You get up to about 200 results per search, and several searches are merged with duplicates removed.

```bash
node maps-business-finder.mjs "dentists in Miami"
node maps-business-finder.mjs "dentists in Miami" "dentists in Miami Beach" "dental clinics in Coral Gables"
```

**2. Grid sweep.** Splits an area into tiles and runs the search in each one. This is the way to get much more out of one city.

```bash
node maps-business-finder.mjs "roofing contractors" --area "Phoenix, Arizona"
node maps-business-finder.mjs "roofing contractors" --area "Phoenix, Arizona" --grid 4
```

The grid size is picked from the size of the area (tiles of about 45 km) unless you pass `--grid`. Each tile takes 10 requests, so an 8x8 grid is 640 requests.

**3. City by city.** For a whole state or country. It finds the area's largest cities on OpenStreetMap and runs `"<search> in <city>"` in each one.

```bash
node maps-business-finder.mjs "roofing contractors" --area "Arizona" --by-city --cities 15
```

### Options

| Option | What it does |
|---|---|
| `--file <path>` | Read searches from a file, one per line |
| `--area "<place>"` | Sweep this place in tiles |
| `--grid <1-8>` | Tiles per side. The default is sized to the area |
| `--by-city` | With `--area`: search the area's largest cities one by one |
| `--cities <n>` | With `--by-city`: how many cities (default 12, max 50) |
| `--format json\|csv\|ndjson` | Output format. The default `json` includes notes and per-search counts |
| `--out <path>` | Write to a file instead of stdout |
| `--only-websites` | Keep only businesses that have a website |
| `--lang <code>` | Google language, default `en` |
| `--concurrency <n>` | Grid requests in flight, default 6 |
| `--budget <seconds>` | Stop after this long and keep what was found |
| `--quiet` | No progress output |

Results go to stdout (or `--out`) and progress goes to stderr, so you can pipe the output. The exit code is `0` when something was found, `1` when nothing was found and `2` for bad arguments.

### Output

Each business looks like this:

```json
{
  "name": "Coava Coffee Roasters",
  "website": "http://www.coavacoffee.com",
  "domain": "coavacoffee.com",
  "phone": "(503) 894-8134",
  "address": "1300 SE Grand Ave a, Portland, OR 97214",
  "city": "Portland, OR 97214",
  "category": "Coffee shop",
  "rating": 4.6,
  "lat": 45.5135494,
  "lon": -122.6606018,
  "fid": "0x54950a0ae93e6b79:0xc63aec4f3d1b3aad",
  "mapsUrl": "https://www.google.com/maps/place/data=!4m2!3m1!1s0x54950a0ae93e6b79:0xc63aec4f3d1b3aad"
}
```

`--format json` wraps the list with `count`, `withWebsite`, a plain-language `note`, `perQuery` (found and new per search) and `sweep` (grid or city details).

Google Maps listings have no email addresses. To get emails, visit each `website` and read its contact page.

## Use it from code

```js
import { run, searchGoogleMaps, sweepArea, geocode, citiesInArea } from "./maps-business-finder.mjs";

const res = await run({ queries: ["dentists in Miami"], onlyWebsites: true });
console.log(res.note);          // "178 unique businesses from 1 search. 159 with a website."
console.log(res.businesses[0]);

await run({ queries: ["roofing contractors"], area: "Phoenix, Arizona", grid: 4 });
await run({ queries: ["roofing contractors"], area: "Arizona", byCity: true, cities: 10 });
```

`run()` takes `queries`, `area`, `byCity`, `grid`, `cities`, `language`, `concurrency`, `budgetSec`, `onlyWebsites` and `onProgress`.

## Use it from an AI agent

[AGENTS.md](AGENTS.md) has short instructions you can give to an AI agent (Claude, GPT, or your own) so it can pick the right mode and handle rate limits by itself.

## Measured results

| Run | Businesses | With a website |
|---|---|---|
| `"dentists in Miami"` | 178 | 159 |
| `"roofing contractors" --area "Scottsdale, Arizona" --grid 2` | 297 | |
| `"roofing contractors" --area "Arizona" --by-city --cities 3` | 406 | 363 |

## How it works

Google Maps loads its results from an internal search endpoint (`google.com/search?tbm=map`). That endpoint returns full place records to a plain HTTP request. This tool sends the same request, reads the records and pages through them 20 at a time.

The 200 limit is per map view, not per search. Searching all of Arizona returns about the same 190 results as searching Phoenix alone, so the tool gets more by sending many small map views (tiles) or one search per city.

Place names for `--area` are looked up on OpenStreetMap ([Nominatim](https://nominatim.org) and [Overpass](https://overpass-api.de)).

## Limits

### Numbers at a glance

| Limit | Value | Why |
|---|---|---|
| Results per search | about 200 | Google stops paging there. "roofing contractors in phoenix" gave 185 |
| Results per page | 20 | Google's page size. One search is at most 10 requests |
| Pause between pages | 0.4 s | To stay gentle on Google |
| Pause between plain searches | 0.8 s | Same reason |
| Time per plain search | about 10 to 20 s | 10 pages plus the pauses |
| Grid size | 1x1 to 8x8 | `--grid`. The default aims at tiles of about 45 km |
| Requests per grid sweep | 10 per tile, up to 640 (8x8) per search line | Every tile is paged to its own 200 |
| Grid requests at once | 6 (default) | `--concurrency`. Lower it if Google starts refusing |
| Cities per `--by-city` run | 3 to 50 (default 12) | `--cities` |
| Smallest city in `--by-city` | 10,000 people | Smaller towns are skipped. Use a grid sweep for rural areas |
| Requests per city | up to 10 per search line | One full search per city |
| Timeout per Google request | 30 s | |
| Timeout per OpenStreetMap request | 20 s for a place lookup, 60 s for a city list (3 servers, 2 rounds, 3 min in total) | Those public servers are often busy |
| Place lookups | 1 per second | OpenStreetMap's usage policy |
| Total run time | no limit unless you pass `--budget <seconds>` | With `--budget`, the run stops and keeps what it found |

### Google's rate limit

Google does not publish its limit, and this tool has not measured the exact point where it starts refusing. What is known:

- Plain searches and grid sweeps of a few hundred requests have run without trouble from one IP address.
- A steady flow of thousands of requests an hour will get the IP blocked for a while.
- When Google refuses, the note says so and the tool keeps everything it found before the refusal. Wait at least a minute, then use a smaller `--grid` or `--concurrency 3`. Running from several IP addresses spreads the load.

### What the data does not include

- **No emails.** Google Maps listings do not show them. Visit each `website` and read its contact page.
- **No review counts, opening hours or photos.** Only the fields listed under [Output](#output).
- **Any field except `name` can be `null`.** Many businesses have no website, and `rating` is sometimes missing (often when a search matches only one business).
- **US-tested.** Requests ask for US results (`gl=us`), and every test so far was on US cities. Other countries usually work because Google reads the place from your words, but they have not been tested.

### Other limits

- **Unofficial.** This uses an undocumented endpoint, not the official Places API, so Google can change it at any time. If every search starts returning nothing, please open an issue.
- **OpenStreetMap is sometimes slow.** `--area` and `--by-city` depend on free public servers. If you get "Could not find" or "No cities found", wait a minute and try again. Set `MAPS_FINDER_CONTACT` to your email or site so they can reach you if needed: `MAPS_FINDER_CONTACT=you@example.com node maps-business-finder.mjs ...`
- **Duplicates are removed by Google's place ID**, so a business found by two searches or two tiles appears once.

## Responsible use

This tool reads public business listings. You are responsible for how you use it: follow Google's terms of service, the laws on contacting businesses where you and they are (for example CAN-SPAM, GDPR and PECR), and keep request volumes reasonable. It is not affiliated with or endorsed by Google.

## License

[MIT](LICENSE)

---

Built for [godzilladn.com](https://www.godzilladn.com).
