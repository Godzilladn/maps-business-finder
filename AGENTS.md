# Instructions for AI agents

You have a tool, `maps-business-finder.mjs`. Use it whenever you need a list of businesses of one kind in a place, for example dentists in Miami, roofers in Arizona or law firms in Chicago. It needs Node 18 or newer and nothing else.

## Command

```bash
node maps-business-finder.mjs "<business type> in <place>" [more searches...] [options]
```

- Results go to stdout, or to a file with `--out`. Progress goes to stderr.
- Exit code `0` means results were found, `1` means nothing was found, and `2` means the arguments were wrong.
- Prefer `--format ndjson` or `--format csv --out <file>` when the list goes into another step. Use the default `--format json` when you want the `note` that explains what happened.

## Pick the mode

| Goal | Command | Expect |
|---|---|---|
| One city, quick | `"dentists in Miami"` | up to ~200 |
| One city, more | several phrasings or nearby areas as separate arguments | ~200 each, merged |
| One city, as many as possible | `"dentists" --area "Miami, Florida"` | 300 to 1000+ |
| A whole state or country | `"dentists" --area "Florida" --by-city --cities 15` | ~150 per city |

## Rules

1. Write searches the way a person types into Google Maps: `"<type> in <place>"`.
2. With `--area`, leave the place out of the search, because the area supplies it: `"roofing contractors" --area "Phoenix, Arizona"`.
3. With `--by-city`, write only the business type. The tool adds `" in <city>"` itself.
4. One search stops near 200 results. To get more, add searches, use `--area`, or use `--by-city`. A bigger area alone does not add results.
5. If you only need businesses you can research or email, add `--only-websites`.
6. There are no emails in the results. To find one, open the business's `website` and read its contact page.

## When something goes wrong

| The note says | Do this |
|---|---|
| "rate limit" or "Google refused some requests" | Wait at least 60 seconds. Then retry with `--concurrency 3` and a smaller `--grid`. Do not retry in a tight loop. |
| "Could not find <place> on the map" | Write the place more fully ("Springfield, Illinois"), or wait a minute because the OpenStreetMap server may be busy. |
| "No cities found" | Wait a minute and retry, or use the grid sweep (`--area` without `--by-city`). |
| "Google returned nothing" | Rephrase as `"<type> in <city>"` with a more common business word. |

Keep volumes modest. A few searches or one grid sweep at a time is fine. Thousands of requests an hour will get the IP blocked for a while.

## Limits

- About 200 results per search (10 requests of 20). A plain search takes about 10 to 20 seconds.
- `--grid` goes from 1 to 8. Each tile is up to 10 requests, so 8x8 is up to 640 requests per search line. Start with the default and only go higher if you need more.
- `--by-city` covers 3 to 50 cities (default 12) and skips places under 10,000 people. For rural areas use a grid sweep.
- Google's exact rate limit is unknown. Several hundred requests in one run have worked, but thousands an hour get blocked.
- No emails, review counts or opening hours. `rating` and `website` are often `null`.
- Tested on US cities. Other countries usually work but are untested.
- No time limit by default. Pass `--budget <seconds>` if you must finish within a time, and the tool keeps what it found.

## Fields

`name`, `website`, `domain`, `phone`, `address`, `city`, `category`, `rating`, `lat`, `lon`, `fid` (Google's place ID), `mapsUrl`. Any of these except `name` can be `null`.
