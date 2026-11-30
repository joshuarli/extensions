# oedo-researcher

A purpose-built researcher for the Oedo Antique Market in Tokyo. It searches
Instagram for the market (in English and Japanese), downloads **still photos
only** — no videos or reels — and ranks accounts that look like antique shops
or market dealers.

## Usage

```
DL_ROOT=/Volumes/Sync/dl-oedo-campaign pnpm dl oedo research [options]
pnpm dl oedo stats --out DIR
pnpm dl oedo build --out DIR
```

The default output root is `$DL_ROOT/oedo-researcher`. Attach to the signed-in
browser on `http://127.0.0.1:9222` (the default backend) before running. No
cookies or tokens are written to disk.

Useful options:

| Option | Meaning |
| --- | --- |
| `--out DIR` | Output root. |
| `--limit-posts N` | Stop after N unique photo posts (default 3000). |
| `--limit-vendors N` | Number of ranked vendors to profile (default 50). |
| `--pages N` | Maximum search pages per query (default 40). |
| `--queries FILE` | Newline-delimited queries instead of the built-in list. |
| `--max-images N` | Photos per carousel post (default 12). |
| `--pause-ms N` | Delay between posts and pages (default 1200). |
| `--max-media-size SIZE` | Skip individual files above SIZE (default unlimited). |
| `--vendor-posts N` | Scan N recent posts from each vendor's profile (0 disables). |
| `--vendor-limit N` | How many vendor profiles to scan (default 100). |
| `--resume` | Continue a parked job after a rate limit or checkpoint. |
| `--extend` | Continue queries that stopped at the per-run page cap. |

Hashtag coverage needs no separate command: Instagram's hashtag page routes
through the same keyword search query, so `#大江戸骨董市` and similar tags can be
listed alongside plain-text queries. A query that stops at `--pages` is left
open (`done: false`), so a later run with a higher `--pages` and `--extend`
continues from the saved cursor.

Ctrl-C stops after the current request and keeps all progress. A rate limit,
checkpoint, or account warning parks the job in `job.json`; re-run with
`--resume` once the browser is usable again.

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

## How it works

The search page issues `PolarisKeywordSearchExplorePageRelayQuery`; its
pagination query is captured from browser traffic and replayed through the
shared Instagram client so cursors are followed directly instead of relying on
infinite scrolling. Each response is decoded with Effect Schema at the network
boundary. A post is accepted only when it has at least one still photo: single
images and carousels whose video slides are ignored. Vendor candidates are
scored from repeated posts, shop terms in English and Japanese, stall numbers,
market mentions, and accounts mentioned repeatedly in captions. Each candidate
is enriched by replaying the profile page query with its user id. With
`--vendor-posts`, the tool then walks each vendor's recent timeline to capture
their inventory and additional market photos.

## Tests

```
pnpm exec vitest run oedo-researcher --maxWorkers=1
```
