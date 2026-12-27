# Letterboxd archive (XSH)

An XSH port of the Letterboxd film metadata archiver. It writes and migrates the same SQLite archive as `letterboxd-archive-cli` and opens existing archives unchanged.

## Use

```sh
letterboxd/letterboxd films --year 2025 --month 1
letterboxd/letterboxd films --slugs-file films.txt
letterboxd/letterboxd films --all --rate 30
letterboxd/letterboxd --help
letterboxd/letterboxd --version
```

The launcher runs the pinned XSH runtime from `xsh-runtime.lock` (or `LETTERBOXD_XSH` / `X_ARCHIVE_XSH`). Run checks and tests with:

```sh
cd letterboxd
xsht check .
X_ARCHIVE_XSH=/path/to/xsh xsht test .
SHADOWDRIVER_CHROMIUM_BINARY=/path/to/chromium X_ARCHIVE_XSH=/path/to/xsh xsht test real_browser
```

Options and environment:

- `--year N` (1870–3000, default 2025), `--month N` (1–12, default 1), `--all`, `--slugs-file FILE`, `--out DIR`, `--pause-ms N`, `--concurrency N`, `--rate N`, `--cdp-url URL`, `--help`/`-h`, `--version`/`-v`.
- `DL_ROOT` provides the default `$DL_ROOT/letterboxd` archive root; otherwise `$HOME/.local/share/dl/letterboxd`.
- `LETTERBOXD_CDP_URL` supplies a CDP endpoint when `--cdp-url` is absent.
- `LETTERBOXD_SHADOWDRIVER` overrides the `shadowdriver-tab` executable.
- `LETTERBOXD_BUILD_REVISION` must be a 7–40 character Git revision for `--version`.

Without a CDP endpoint the launcher starts or reuses Helium, Chromium, or Google Chrome with a dedicated profile at `$XDG_STATE_HOME/dl/browser-profiles/letterboxd` (or `~/.local/state/dl/browser-profiles/letterboxd`), never the everyday profile. Requests go through one hidden tab opened with `shadowdriver-tab - https://letterboxd.com`; the endpoint is sent on stdin and the control argument is `-`.

Requests and parsing happen in the browser. `page.js` fetches and parses one batch of up to `--concurrency` films or release index pages in one `evaluate` call, using the browser's `DOMParser` and the browser's own cookies. It applies `--rate`, `--pause-ms`, server retries, session refresh, sign-in and redirect rules independently per film or index page so one failure does not discard the other results. XSH keeps option handling, scheduling, validation of returned records against declared types, storage, resume and signals.

A Cloudflare challenge opens the challenged page in a visible tab in front of the user with `{"op":"show","url":...}` in the same browser profile. The hidden tab polls for clearance for up to five minutes through `page.js`; once clear (or after the wait), `{"op":"hide"}` closes the visible tab and the run either continues with the cleared page or stops with the challenge reason.

Stop signals `SIGINT`, `SIGTERM`, `SIGHUP`, and `SIGQUIT` stop after the current film, flush pending metadata, and let the next run resume. A second stop signal exits by the original signal.

## Archive contents

`<out>/letterboxd.sqlite` is schema version 9, with a `letterboxd.sqlite.lock` file held by a running crawl. Tables:

- Film records: `films`, `genres`, `themes`, `studios`, `countries`, `languages`, `release_types`, `people`, `roles`, `characters`, `authors`, `certifications`, `release_notes`, plus relation tables `film_genres`, `film_themes`, `film_studios`, `film_countries`, `film_languages`, `alternative_titles`, `cast_members`, `crew_members`, `releases`, `reviews`, `review_bodies`, and `films_fts` (title/original/alternative-title full-text index).
- Crawl state: `scans` (completed release years and months), `scan_positions` (resume page and last href), and `meta` (`schema_version` and `scan_positions_scope`).

Review HTML is stored zlib-deflated in `review_bodies`, with each body prefixed by its 4-byte little-endian length inside the deflated block. Artwork URLs that match Letterboxd's resized template are factored into `F:p:<version>` / `F:b:<id>:<version>` and expanded on read. Opening an archive migrates schema versions 4–8 to 9, repairs a false version-9 stamp with an older shape, and rejects versions outside 4–9 with the original message. `scan_positions` for month scans are discarded once through `scan_positions_scope`.

`letterboxd/ops/` replaces the Python helpers: `sqlite-backup.xsh`, `film-count.xsh`, `validate-sqlite.xsh`, `json-field.xsh`, and `write-manifest.xsh`, plus Python-free `supervised-crawl.sh`, `crawl-watchdog.sh`, and `drive-snapshot.sh` (set `LETTERBOXD_XSH` or put `xsh` on PATH).

## Deliberate differences

- **Single browser parser.** HTML fetching and parsing live only in `page.js`; the old XSH HTML parser is gone. Returned records are validated in XSH against the declared record types before storage.
- **Session refresh is an in-page fetch.** Sign-in recovery refreshes browser clearance with a fetch to `/films/` inside the same `evaluate` call instead of navigating the hidden tab, so the batch can retry only the affected film or release index page. Server retries, redirect checks, `--rate` and `--pause-ms` also run per film or page in `page.js`.
- **One hidden tab, batched films.** Each `evaluate` call handles up to `--concurrency` films or release index pages; requests inside a film are fetched together and the shared rate limiter persists across calls. A failed result stays local to its entry and successful entries from the same call are still stored.
- **Visible challenge tab.** Cloudflare clearing uses `show`/`hide` on the same dedicated-profile browser. The hidden tab polls clearance and the visible tab is closed on timeout, error or interrupt.
- **No lookup caches.** Normalized IDs are inserted and selected directly instead of using the TypeScript in-memory LRU nickname caches; stored rows and behavior match.
- **File-based zlib compression.** XSH's compression API is file-based, so review bodies are deflated/inflated through temporary files while keeping the exact same zlib length-prefixed block format.
- **Signal polling.** Signals are captured and polled rather than delivered by callbacks. Same-type signals coalesce in the runtime; a distinct pending second signal forces exit by the stored original signal as tested.
- **Ops manifest JSON.** `write-manifest.xsh` emits the same sorted indent-2 manifest bytes as the old Python snippet.
