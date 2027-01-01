# Letterboxd archive

Saves public Letterboxd film metadata to one SQLite database. It is written in
XSH and reaches Letterboxd through one hidden browser tab driven by
[shadowdriver-tab](https://github.com/joshuarli/shadowdriver#drive-one-tab-from-another-process).

## Set up

1. Install the browser driver: `cargo install --locked --path ../shadowdriver --bin shadowdriver-tab`.
   `LETTERBOXD_SHADOWDRIVER` names another build.
2. Run `./dl letterboxd films --year 2025 --month 1`, or `xsh/run letterboxd/main.xsh films` directly.
   `--help` lists every option.

## Watched films as CSV

`./dl letterboxd watched USERNAME --out USERNAME-watched.csv` writes one
`title,rating` row per watched film, in page order. Ratings are the member's
star ratings (for example `3.5`); watched films without a rating get an empty
rating. The default output is `<username>-watched.csv` in the current directory.
`--cdp-url` or `LETTERBOXD_CDP_URL` attaches to an existing browser instead of
the dedicated profile. No archive is written.

The launcher uses the runtime pinned in `xsh/runtime.lock` through
the vendored Buildlib bootstrap. Set `DL_XSH` to an `xsh` binary
to override it.

Without `--cdp-url` or `LETTERBOXD_CDP_URL`, the run starts or reuses Helium,
Chromium or Google Chrome with its own profile in
`~/.local/state/dl/browser-profiles/letterboxd` (or under `$XDG_STATE_HOME`).
Your everyday profile is not touched. Public pages need no login.

## What a run does

- **Reading.** `page.js` fetches and parses up to `--concurrency` films or index
  pages in one call inside the tab, with the browser's cookies and `DOMParser`.
  The XSH side checks each returned record against its declared type, stores it
  and decides what to retry. One failed film does not discard the others.
- **Retries.** A server error waits 5 s, twice at most. A 429 or a redirect to
  sign-in causes one real page navigation for the whole batch, then a wait of
  20 s and later 60 s, and only the unread pages are read again.
- **Cloudflare check.** The page opens in a visible tab and the run waits up to
  five minutes for you to complete it, then closes the tab and continues. The
  TypeScript version ended the run when this happened mid-crawl.
- **Stopping.** SIGINT, SIGTERM, SIGHUP and SIGQUIT save what was read and the
  next run resumes. A second signal exits at once.

## The archive

`$DL_ROOT/letterboxd/letterboxd.sqlite` (default root `~/.local/share/dl`), schema
version 9. Opening an archive migrates versions 4 to 8 in place and rejects any
other version; copy an old archive first.

It holds identifiers, titles, runtime, release tables, synopsis, genres, themes,
studios, countries, languages, cast and crew, artwork URLs, aggregate ratings,
public statistics, and the twelve popular reviews on each film page with their
full text. It holds no images, comments, recent reviews, lists, watch
availability, member activity, or anything that can be derived from a slug.

- Review HTML is one zlib block per film in `review_bodies`; each body follows its
  4-byte little-endian length.
- Artwork URLs that match Letterboxd's template are stored as `F:p:<version>` or
  `F:b:<id>:<version>` and expanded on read.
- `films_fts` is a title index. Rebuilding it is a separate step, because keeping
  it current halved write speed.
- `scans` records finished years (month 0) and months. `scan_positions` is where
  `--all` resumes; month scans never save one.

On 1,000,000 generated films the database takes 2,335 bytes per film. Tried and
rejected as not worth their cost: a higher zlib level, zstd, 16 KiB pages, packed
rating counts, a dictionary for alternative titles, and compressed synopses.
Storing a film with a large cast and twelve reviews takes about 45 ms, half of it
compressing reviews through a temporary file, because XSH has no in-memory zlib.
Raw results are in `docs/benchmarks/letterboxd-v*.json`; they were measured with
the earlier TypeScript writer, which used the same schema.

## Crawl every film

**On hold: do not start or resume the full crawl without the owner's explicit
authorization.** When it is given:

1. Put the archive on a local disk, never a cloud mount, and check that no crawl runs.
2. Back it up: `xsh/run letterboxd/ops/sqlite-backup.xsh SOURCE COPY`.
3. Run `letterboxd/ops/supervised-crawl.sh` and `letterboxd/ops/crawl-watchdog.sh`.

`films --all` reads every release year, newest first, and skips films already
stored. The supervisor restarts it after a crash or its planned restart every
15,000 films. Only one supervisor can hold the local lock. After the third
failure in an hour the supervisor stops restarting its child. A planned
rotation (exit 42) does not count. The watchdog checks every ten minutes
and exits on completion, loss of the supervisor, repeated crashes or three
intervals without log growth. It copies the database every two hours when
free space covers two database copies and a 256 MiB reserve.
A crawl takes days. `--rate` limits requests per second; without it a crawl makes
about 40.

Films that the release index never lists can be added with
`films --slugs-file FILE`, one slug per line.

`letterboxd/ops/drive-snapshot.sh` publishes the watchdog's copy to Google Drive with
`gdrive`. The three shell launchers only start the pinned XSH runtime.

- `publish` finishes pending uploads first. A verified payload and manifest
  make an immutable generation. Only completed staging directories are
  pruned. `SNAPSHOT_KEEP` must be positive and defaults to 3.
- `verify GENERATION` checks both hashes, SQLite integrity and the film count.
- `restore GENERATION PATH` checks the same data before replacement and
  refuses the live file and destinations with a nonempty WAL.

Set `DL_ROOT` to the archive root. `GDRIVE` selects the executable and
`GDRIVE_PROFILE` defaults to `personal`. `SNAPSHOT_ROOT` defaults to
`drive://archives/letterboxd/`. Set `SNAPSHOT_ZSTD=1` for compression.
`SNAPSHOT_RESERVE_BYTES` defaults to 268435456. Transfer failures preserve
the gdrive exit code. On exit 7 repeat the same command. Tests use a
loopback service. Real Drive needs the owner's sign-in.

## Tests

```sh
cd letterboxd
xsht check .
SHADOWDRIVER_CHROMIUM_BINARY=/path/to/chromium xsht test .
cd .. && DL_XSH=/path/to/xsh ./node_modules/.bin/vitest run letterboxd/tests/drive
```

`fixtures/pages` holds saved Letterboxd pages. `fixtures/recorded` holds what the
TypeScript version made of them, and an archive it wrote. Without
`SHADOWDRIVER_CHROMIUM_BINARY` the test of `page.js` in a real browser is skipped.
The Drive test needs `gdrive` and uses a local stand-in for Drive. CI has no XSH
runtime, so it runs none of these.
