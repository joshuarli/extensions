# oedo-researcher

A purpose-built researcher for the Oedo Antique Market in Tokyo. It searches
Instagram for the market (in English and Japanese), downloads **still photos
only** — no videos or reels — and ranks accounts that look like antique shops
or market dealers. It is written in XSH and drives Instagram through one hidden
tab with
[shadowdriver-tab](https://github.com/joshuarli/shadowdriver#drive-one-tab-from-another-process),
the same browser transport as the sibling Instagram archiver. Credentials stay
in the browser page; no cookie or token is written to disk.

## Use

1. Install the browser driver:
   `cargo install --locked --path ../shadowdriver --bin shadowdriver-tab`.
   `INSTAGRAM_ARCHIVE_SHADOWDRIVER` names another build.
2. Sign in to Instagram in a Chromium browser with a CDP endpoint at
   `http://127.0.0.1:9222`, or pass `--cdp-url`. On the `bctl` backend
   (`--backend bctl`), the session defaults to `instagram-archive` or
   `--session NAME`.
3. Run `pnpm dl oedo <command> [options]`, or
   `xsh/run oedo-researcher/main.xsh <command>` directly. The launcher uses the
   runtime pinned in `xsh/runtime.lock`; set `DL_XSH` to an `xsh` binary on a
   machine without that runner.

```
DL_ROOT=/Volumes/Sync/dl-oedo-campaign pnpm dl oedo research [options]
pnpm dl oedo repair [options]
pnpm dl oedo stats --out DIR
pnpm dl oedo build --out DIR
```

The default output root is `$DL_ROOT/oedo-researcher` (or
`~/.local/share/dl/oedo-researcher` when `DL_ROOT` is unset).

| Option | Meaning |
| --- | --- |
| `--out DIR` | Output root. |
| `--media-dir DIR` | Photo directory inside the output root (default `photos`). |
| `--queries FILE` | Newline-delimited queries instead of the built-in list; a line starting with `# ` is a comment. |
| `--limit-posts N` | Stop after N unique photo posts (default 3000). |
| `--limit-vendors N` | Number of ranked vendors to profile (default 50). |
| `--pages N` | Maximum search pages per query (default 40). |
| `--max-images N` | Photos per carousel post (default 12). |
| `--pause-ms N` | Delay between posts and pages (default 1200). |
| `--max-media-size SIZE` | Skip individual files above SIZE (default unlimited, `0`). |
| `--rate-limit-retries N` | Retry a 429 after its `Retry-After` hint before parking (default 3). |
| `--repair-limit N` | Posts to check with `repair` (default all, `0`). |
| `--vendor-posts N` | Scan N recent posts from each vendor's profile (0 disables). |
| `--vendor-limit N` | How many vendor profiles to scan (default 100). |
| `--resume` | Continue a parked job after a rate limit or checkpoint. |
| `--extend` | Continue queries that stopped at the per-run page cap. |
| `--cdp-url URL` | CDP endpoint (default `http://127.0.0.1:9222`). |
| `--backend NAME` | `helium` (default) or `bctl`. |
| `--session NAME` | bctl session name. |
| `--help, -h` | Show help. |

Hashtag coverage needs no separate command: Instagram's hashtag page routes
through the same keyword search query, so `#大江戸骨董市` and similar tags can be
listed alongside plain-text queries. A query that stops at `--pages` is left
open (`done: false`), so a later run with a higher `--pages` and `--extend`
continues from the saved cursor.

Exit status is `0` on success, `1` for runtime failures, `2` for usage errors,
`3` for a parked job, and the process dies by `SIGINT` on Ctrl-C.

## Output

- `posts.jsonl` — one record per unique post: shortcode, author, caption,
  hashtags, mentions, stall number when present, and the best image URL per
  photo slide.
- `photos/` — downloaded JPEGs named `<shortcode>.jpg` or
  `<shortcode>_<n>.jpg`.
- `vendors.jsonl` — ranked accounts with a score, evidence, profile biography,
  website, business status and follower count.
- `index.html` — browsable, filterable photo gallery.
- `vendors.html` — ranked vendor/shop table with category and follower counts.
- `vendors.md` — the same vendor directory as Markdown.
- `state.json` — per-query cursors and counters for resume.
- `job.json` — the parked-job marker; absent when no job is parked.
- `run.lock` — the active-run lock holding the process id.

## Resilience

- Pacing adapts: the delay doubles after a rate limit, honors the server's
  `Retry-After` hint, and decays back toward `--pause-ms` after sustained
  success. A 429 is retried up to `--rate-limit-retries` before parking.
- A failed page re-captures the search session once and retries from the same
  cursor; a changed search response shape parks the job with a clear message
  instead of silently finishing a query.
- `repair` walks stored posts, re-downloads missing photos, and refreshes
  expired media URLs by re-reading the post page, so transient download
  failures are recoverable without re-scraping.
- A killed run leaves at most one torn line at the end of `posts.jsonl`. It is
  ignored on load, the next `research` run removes it, and its post is found again.
- `run.lock` stops two research runs from clobbering the same archive. A stale
  lock left by a dead process is recovered on the next run.
- Text and media files are published atomically beside their targets and
  renamed into place; foreign staging files are left alone and a failed write
  leaves existing output whole.

Ctrl-C stops after the current request and keeps all progress. A rate limit,
checkpoint, or account warning parks the job in `job.json`; re-run with
`--resume` once the browser is usable again. A parked job refuses work until
`--resume` is passed.

## How it works

The search page issues `PolarisKeywordSearchExplorePageRelayQuery`; its
pagination query is captured from browser traffic and replayed through the
shared Instagram request policy so cursors are followed directly instead of
relying on infinite scrolling. Responses are decoded at the network boundary. A
post is accepted only when it has at least one still photo: single images and
carousels whose video slides are ignored. Vendor candidates are scored from
repeated posts, shop terms in English and Japanese, stall numbers, market
mentions, and accounts mentioned repeatedly in captions. Each candidate is
enriched by replaying the profile page query with its user id. With
`--vendor-posts`, the tool then walks each vendor's recent timeline to capture
their inventory and additional market photos.

The browser session, request policy, account check, media fetch, timeline
parser, typed failures, signals and file helpers are imported from the sibling
`instagram` package in this repository. `instagram/browser.xsh` exposes one
capture path for the page's own GraphQL forms and one query path through the
request policy, used by both the archiver and this researcher.

## Differences from the TypeScript version it replaced

- The browser transport is `shadowdriver-tab` over CDP instead of Playwright;
  browser environment variables are the Instagram archiver's
  (`INSTAGRAM_ARCHIVE_SHADOWDRIVER`, `INSTAGRAM_ARCHIVE_BACKEND`,
  `INSTAGRAM_ARCHIVE_SESSION`, `INSTAGRAM_ARCHIVE_CDP_URL`,
  `INSTAGRAM_ARCHIVE_ORIGIN`).
- Page form capture polls for up to 15 s x pace (instead of 15 s) and scales
  pacing waits by the command's pace; tests use the smallest pace setting.
- Search and profile URLs honor `INSTAGRAM_ARCHIVE_ORIGIN` for loopback replay
  instead of always naming `https://www.instagram.com`.
- The first Ctrl-C banner is the shared Instagram archiver wording, followed by
  the researcher's own interrupt status line; both keep progress and die by
  `SIGINT`.
- Profile query variables preserve their top-level key order; nested objects in
  captured query variables are encoded with sorted keys.
- A torn last line of `posts.jsonl` is removed before new records are added. The
  TypeScript version appended to it, which made the file unreadable.
- `--max-media-size` values above 9007199254740991 bytes are rejected with the
  usage error instead of losing precision.
- Profile website URLs are normalized for ordinary `http(s)` URLs; exotic WHATWG
  normalizations (IDN hosts, default ports, dot-segment paths) are not
  reproduced.

Commands, flags, defaults, help text, exit statuses, file names and formats,
JSONL records, `state.json`, `job.json`, and rendered pages and Markdown match
the TypeScript version for the recorded reference inputs. The XSH version has
not been run against live Instagram.

## Checks

```sh
cd oedo-researcher
xsht check .
xsht test .
```

The tests replay saved responses through a stand-in driver and never contact
Instagram. `tests/fixtures/recorded/` holds what the TypeScript version answered
for the same inputs, together with the pages, Markdown, JSONL, state and job
files it wrote, so its results stay the reference now that its code is gone.
The XSH tests run the real command against the replayed driver, including full
research, resume, `--extend`, rate-limit retries and parking, re-capture, shape
changes, vendor scans, repair, torn lines, locks, Ctrl-C, stats and build.
