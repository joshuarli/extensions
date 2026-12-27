# Instagram archiver

Records Instagram profiles, tagged posts and the signed-in account's saved posts,
downloads their media, and renders a static offline site. It is written in XSH
and talks to Instagram through one hidden browser tab driven by
[shadowdriver-tab](https://github.com/joshuarli/shadowdriver#drive-one-tab-from-another-process).
Credentials stay in the browser page; no cookie, token or header is written to disk.

## Use

1. Install the browser driver:
   `cargo install --locked --path ../shadowdriver --bin shadowdriver-tab`.
   `INSTAGRAM_ARCHIVE_SHADOWDRIVER` names another build.
2. Sign in to Instagram in a Chromium browser that has a CDP endpoint at
   `http://127.0.0.1:9222`, or pass `--cdp-url`. On the `bctl` backend
   (`--backend bctl`), the session defaults to `instagram-archive` or
   `--session NAME`.
3. Run `pnpm dl ig <command> [options] [@username ...]`, or
   `xsh/run instagram/main.xsh <command>` directly. The launcher uses the runtime
   pinned in `xsh/runtime.lock` through `~/usr/bootstrap/xsh-run`. Set `DL_XSH` to
   an `xsh` binary on a machine without that runner.

```sh
pnpm dl ig update @alice             # scan, then download missing media
pnpm dl ig update --tagged @alice    # posts where @alice is tagged
pnpm dl ig update --saved            # your own saved posts
pnpm dl ig update --saved @alice     # a profile's Saved tab
pnpm dl ig update                    # every collection already in the archive
pnpm dl ig build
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
`$INSTAGRAM_ARCHIVE_BACKEND`, `$INSTAGRAM_ARCHIVE_SESSION` and
`$INSTAGRAM_ARCHIVE_CDP_URL` stand in for the matching flags when they
are absent.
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
- **Binding an older archive.** The owner is never guessed from a username, a
  directory or the current browser. If you know the original account ID, pass it
  once: `pnpm dl ig scan --saved --out DIR --expected-account-id ID`. If you do not,
  keep that archive offline and choose a new `--out`. Do not change the signed-in
  account while a command runs: the account is checked when it connects.
- **Refusals.** On a command that connects, symlinked, dangling, non-regular or ambiguous `archive.db`,
  collection markers and `job.json` entries are refused before connecting or
  touching their targets. The selected archive root itself may be a directory
  symlink. Unknown formats, malformed owned schemas, legacy conflicts and
  symlinked-out media paths fail closed.
- **Stops and parking.** A security checkpoint, account warning, rejected
  session, rate limit or unrecognized GraphQL answer is not retried past the
  rule. Typed request failures that park write `job.json`; later online runs
  refuse work until `--resume`. A stop signal saves the current committed page or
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

Collections are `@username`, `@username-tagged`, `@username-saved`, and
`@account-saved` for your own saved posts. A tagged post keeps its author's
username. Pass the same `--media-dir` to downloads, builds and compaction.

Archives from before the layout was flattened use
`<out>/ig-<account-id>/collections/<name>/`. Move each `<name>` folder to
`<out>/@<name>/` once, then run `build`.

After `compact`, replace a media file instead of editing it in place, because other
collections may share its bytes through a hard link.

Keep an archive out of Git and do not publish it.

## Differences from the TypeScript version it replaced

- Only `/api/graphql` is watched for the page's own queries. The TypeScript version
  matched any POST with the query's form field.
- When a watched page query is itself refused, the job parks as `auth` or
  `rate_limit`. The TypeScript version could report a malformed answer instead.
- `ffmpeg` is told the `mp4` format, so muxing works for the staged file name.

Flags, output, exit statuses, `archive.db`, `job.json`, legacy imports and the
rendered site are unchanged.

## Code

`command.xsh` parses and orders commands; `browser.xsh` owns the tab, account
check, retries and media requests; `model.xsh` decodes pages and media;
`archive_db.xsh` is the SQLite store. The other modules are named for the command
or the job they do.

## Checks

```sh
cd instagram
xsht check .
SHADOWDRIVER_CHROMIUM_BINARY=/path/to/chromium xsht test .
```

The tests replay saved responses through a stand-in driver. With
`SHADOWDRIVER_CHROMIUM_BINARY` set, one test also runs `scan` through the real
`shadowdriver-tab` and Chromium against a loopback server; it needs that driver
installed. `tests/fixtures/recorded/` holds what the TypeScript version answered for
the same inputs, with archives and sites it wrote, so its results stay the
reference now that its code is gone. The XSH version has not been run against live
Instagram.
