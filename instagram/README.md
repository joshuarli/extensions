# Instagram archiver

Records Instagram profiles, tagged posts and the signed-in account's saved posts,
downloads their media, and renders a static offline site. It is written in XSH
and talks to Instagram through one hidden browser tab driven by
[shadowdriver-tab](https://github.com/joshuarli/shadowdriver#drive-one-tab-from-another-process).
Credentials stay in the browser page. This package is not yet wired into `pnpm dl`;
run it through its launcher.

## Use

1. Install the browser driver:
   `cargo install --locked --path ../shadowdriver --bin shadowdriver-tab`.
   `INSTAGRAM_ARCHIVE_SHADOWDRIVER` names another build.
2. Sign in to Instagram in a Chromium browser that has a CDP endpoint at
   `http://127.0.0.1:9222`, or pass `--cdp-url`. On the `bctl` backend
   (`--backend bctl`), the session defaults to `instagram-archive` or
   `--session NAME`.
3. Run `instagram/instagram <command> [options] [@username ...]`, or use the XSH
   runtime pinned in `xsh-runtime.lock` through `~/usr/bootstrap/xsh-run`. Set
   `INSTAGRAM_XSH` to an `xsh` binary on a machine without that runner.

With the parent cutover, `pnpm dl ig` becomes the entry point. Without it, run
`instagram/instagram` directly, for example:

```sh
./instagram/instagram scan @alice
./instagram/instagram scan --tagged @alice
./instagram/instagram scan --saved
./instagram/instagram get @alice
./instagram/instagram update @alice
./instagram/instagram following
./instagram/instagram build
./instagram/instagram compact
./instagram/instagram info
```

Commands:

- `scan` records a profile, its Tagged tab (`--tagged`), or the signed-in
  account's Saved tab (`--saved`). Pages are committed with their cursor in one
  transaction; a complete collection is read from the newest page on the next
  run, and an incomplete one resumes from its cursor.
- `get` downloads missing media for recorded posts. Posts without embedded media
  are resolved from their post page; videos first try the authenticated DASH
  tracks and otherwise use the standard URL. `--limit N` bounds new downloads and
  `--max-media-size SIZE` skips larger media (`0` is unlimited).
- `update` scans the selected or known collections, then downloads their missing
  media.
- `build` renders the static site and its README without a browser.
- `compact` hard-links byte-identical `.jpg` and `.mp4` media inside the archive
  by SHA-256 content, resuming from already indexed files.
- `info` summarizes collections and posts without a browser.
- `following` prints the signed-in account's following list. It never binds or
  creates an archive.

Options: `--out DIR` (`$INSTAGRAM_ARCHIVE_DOWNLOADS`, else `$DL_ROOT/ig`, else
`~/.local/share/dl/ig`), `--media-dir DIR` (relative, default `media`),
`--pause-ms N` (default 1500, `0` allowed), `--max-media-size SIZE` (default
512MB; suffixes `k`, `M`, `G`), `--limit N`, `--resume`,
`--expected-account-id ID` (connected commands only), `--backend helium|bctl`,
`--session NAME`, `--cdp-url URL`, `--tagged`, `--saved`, `--help`, `--version`.
Exit status is `0` on success, `2` for usage or admission refusal, `1` for other
failures, `3` for a parked job, and the process dies by `SIGINT` on Ctrl-C.

## Safety rules

- **Account before writes.** Every write checks the archive's owner and the
  signed-in account before saving. The first valid account-authenticated write
  binds an empty archive to that account; `following`, `info`, `build` and
  rejected runs never bind or import. An owned archive refuses another account
  or a contradictory `--expected-account-id` without changing any file. Historical
  archives (legacy folders, unflattened layouts, or unowned rows) need an explicit
  `--expected-account-id` before their first write.
- **Refusals.** Symlinked, dangling, non-regular or ambiguous `archive.db`,
  collection markers and `job.json` entries are refused before connecting or
  touching their targets. The selected archive root itself may be a directory
  symlink. Unknown formats, malformed owned schemas, legacy conflicts and
  symlinked-out media paths fail closed.
- **Stops and parking.** A security checkpoint, account warning, rejected
  session, rate limit or unrecognized GraphQL answer is not retried past the
  rule. Typed request failures that park write `job.json`; later online runs
  refuse work until `--resume`. `SIGINT` saves the current committed page or
  media file, exits by the signal, and resumes next run. A second Ctrl-C forces
  exit. A second command on the same archive is refused by `.archive-lock`.
- **Atomic files.** Text, media and job files are staged beside their targets,
  written with mode `0600`, fsynced and renamed into place. Foreign staging files
  are left alone and a failed page or file leaves existing output whole.

## What an archive holds

- `archive.db` — SQLite with `application_id` `0x444c4947`, strict `collections`,
  `posts`, `membership` and `media_files` tables; `user_version` 1 is the existing
  legacy schema, 2 adds the singleton `archive_identity` owner. Existing archives
  open unchanged and legacy `@<key>/state.json` + `records.jsonl` files are
  imported once.
- `@<key>/state.json` and `@<key>/records.jsonl` — legacy collection files kept
  unchanged; `state.json` is the checkpoint, `records.jsonl` the append-only
  records.
- `@<key>/<media-dir>/` — downloaded photos and videos (one file named
  `<shortcode>.<ext>` or `<shortcode>_<n>.<ext>` for carousels; identical bytes
  are hard-linked by `compact`). Older `images/` directories are migrated on the
  first build that sees them.
- `index.html`, `site.css`, `README.md`, `@<key>/<key>.html`,
  `@<key>/data/<key>.json` — the generated offline site, byte-identical to the
  TypeScript renderer for the same archive.
- `job.json` — the parked-job marker with reason, message, operation, collection,
  last completed shortcode and timestamp; absent when no job is parked.
- `.archive-lock` — the SQLite exclusive lock file used by online and offline
  commands.

Keep an archive out of Git and do not publish it.

## Deliberate differences from the TypeScript archiver

- The CLI is XSH and attaches to a browser only through `shadowdriver-tab`'s
  `evaluate`, `navigate` and `response` operations over stdin. Profile and tagged
  query capture records responses during navigation and reads their request
  bodies with `response` + `request_body`; it does not patch page JavaScript or
  click tabs. The port records `/api/graphql`, the only GraphQL path shown by the
  repository's recipes and fixtures; TypeScript matches the friendly form field on
  any POST path, so the port is narrower there. Media bytes are fetched directly
  without session cookies, as the reference does.
- Graph query responses share the request retry policy: 401/403 raise `auth`, 429
  raises `rate_limit` using `Retry-After`, and status 0 or 5xx uses the same
  bounded retry as other requests. In TypeScript an observed page-query outcome
  bypasses that policy and can surface as a non-JSON shape failure; here those
  responses park with `auth`/`rate_limit` (exit 3) where applicable.
- `archive.db`, `job.json`, legacy imports and the rendered site keep the
  reference layouts and compatibility, including the strict SQLite schema and
  account binding. `build` and `info` need no browser.
- Video muxing passes an explicit `mp4` muxer to `ffmpeg` for the staged
  `.mux.part` output, so the mux works when the temporary name has no extension.
- The tests use a local replayed Shadowdriver driver and saved response fixtures.
  An optional real Chromium test drives the real `shadowdriver-tab` against a
  loopback server when `SHADOWDRIVER_CHROMIUM_BINARY` is set; live Instagram
  endpoints and a real Instagram session are not exercised.

## Code

`command.xsh` parses and orders commands; `browser.xsh` owns the tab, session
guard, retries and media fetch; `model.xsh` decodes pages and media; `archive_db.xsh`
is the SQLite store; `scan.xsh`, `get.xsh`, `compact.xsh`, `build.xsh`,
`render.xsh`, `layout.xsh`, `job.xsh`, `video.xsh`, `control.xsh`, `failures.xsh`,
`fsutil.xsh` and `cli_args.xsh` hold the remaining behavior. `tests/` has native
tests; `tests/support.xsh` and `tests/cli_flow.xsh` set up the replayed driver and
local media server.

## Checks

```sh
cd instagram
xsht check .
xsht test .
```

The suite runs differential tests against the TypeScript modules with Node, opens
TypeScript-written archives from XSH, and compares TypeScript and XSH rendered
site trees byte for byte. It uses saved responses and local fixtures only.
