# x-archive-cli

`x` archives your X data to local folders you own — cumulative archives driven
entirely from the terminal. Bookmarks, likes and lists use the X GraphQL
credentials that the suite extension captures. Profiles are archived by
[x-profile](../x-profile/README.md), which works in a hidden browser tab and needs
no extension. The extension's own popup can save one profile or thread as an HTML
file.

It does not need a browser download pipeline (which keeps failing on
long MV3 exports) and it never stores cookies on disk: the session is
read from your running Helium — or a dedicated bctl appliance with
`--backend=bctl` — over CDP on each invocation. Everything
it saves is bookmarks/likes/profile exports in a folder you can open,
keep, or move.

## Use

```sh
pnpm dl x download self                 # bookmarks + likes, posts JSON + media + render
pnpm dl x download token___garden       # @handle or x.com profile URL: posts, reposts, replies
pnpm dl x download token___garden       # same command updates it: only newer posts are fetched
pnpm dl x download inve1ns cleanjpg     # several profiles, one after another (serial)
pnpm dl x download self inve1ns         # self and profiles in one run
pnpm dl x download cleanjpg --single-file  # also save the profile as one HTML file
pnpm dl x download cleanjpg --history 2021-11  # also search one month for missed posts
pnpm dl x lists                         # save your following and followers lists
pnpm dl x download self --export-only   # re-export from saved data, no re-collection
pnpm dl x download self --no-render     # skip archive.html
pnpm dl x download cleanjpg --offline   # render without fetching missing pictures
pnpm dl x download self --collect-only  # collect only
pnpm dl x download cleanjpg --max-media-size=0   # no media size limit
pnpm dl x download token___garden --out=/path   # downloads root (default $DL_ROOT/x)
```

Targets are processed serially in the order given; a failure stops the run, and
re-running resumes each target from its saved checkpoint.

`x download self` also writes your following and followers lists to
`$DL_ROOT/x/<your-handle>/social-<date>/following.json` and `followers.json`.
Each file records the account id, capture time and the observed user ids,
handles and names. The lists are re-observed from x.com when their query IDs
are missing or rejected, so a rotated GraphQL operation does not silently
produce an empty file. `x lists` saves only the two lists without re-running
bookmarks or likes.

`x` writes exports to a well-known root, `$DL_ROOT/x`
(`~/.local/share/dl/x` by default; `X_ARCHIVE_DOWNLOADS` or `--out=DIR`
overrides it). A self export writes `<root>/<your-handle>/bookmarks-<date>/` and
`<root>/<your-handle>/likes-<date>/`; existing flat self folders are moved
under the handle on the first run. Dates use UTC. `x-archive/layout.xsh` checks
every destination before moving the first folder. An existing destination,
including a dangling symlink, stops the move. Use ordinary directories for
the handle and dated exports. Individual renames can be retried if a run stops
partway through.

XSH publishes the bookmarks and likes JSON files twice, first with saved posts
and then with the media manifest. Each pass streams rows to a private staging
directory beside the destination and replaces the previous file only after
the complete stream has been received and synced. The same writer publishes
`following.json` and `followers.json` separately as each list finishes. Each
file retains the original user order and the count of rows in that file.

XSH decodes bookmarks, likes, bookmark folders, following and followers.
Bookmark and like pages retain the original tweet payload alongside normalized
fields. A malformed timeline discards all posts and cursors from that page.
An invalid folder rejects its entire page. Social lists count unsupported entries and preserve
the order of valid users until the collector deduplicates them by ID. The CLI
uses the TypeScript parser if the pinned XSH JSON codec rejects the input
because of its size or integer range. Other decoder failures stop the scan.

A profile export writes `<root>/<handle>/` and is
updated in place on every re-run: `x download <handle>` fetches only posts
newer than what is already archived and stops as soon as a timeline page is
fully covered by the archive. Each export folder holds `<kind>.json`
(`bookmarks.json`, `likes.json`, or `posts.json`), a `media/` folder with
the actual files, `debug.json`, and `archive.html` — a static, X-styled page
of the whole archive (lazy-loaded media, inline lightbox; the page carries
one small inline script and makes no external requests). The page references
`media/` relatively, so the
folder must travel intact (a 13 GB inlined file helps nobody); open
`archive.html` to browse the archive. `--export-only` and `--offline` never fetch
profile assets: they use cached files in `media/` or neutral placeholders.

`--single-file` also writes `<root>/<handle>/<handle>.html`, a page that travels
alone: conversations newest first by year, with pictures inside the file.
Photos are stored at X's medium size, and videos as a poster with a link to X.
With `--export-only` or `--offline` it holds only the photos already in
`media/`. The page states how many posts X counts on the account when the
archive holds fewer.

The JSON carries a `media_manifest` with each file's source URL, status, size
and hash. The HTML uses it to link local files and marks skipped or failed
media instead of leaving a broken image.

`collection: complete` in `debug.json` means X's timeline was fully
scanned; [x-profile](../x-profile/README.md#is-an-archive-complete) explains what
that proves for a profile. X rate-limits large timelines aggressively; if a run
stops early, re-running resumes from the saved cursor — saved pages are retained
either way.

## How it works

- `x-archive/command.xsh` parses `lists`, `download self` and mixed targets.
  The option definitions also generate the help text. Node receives the ordered
  targets and profile flags after validation and resolves the default output
  directory. `cli/media_size.xsh` handles size limits for both X collections
  and ChatGPT archives.

- **Profiles**: `x` hands neighbouring profile targets to one
  [x-profile](../x-profile/README.md) run, which owns their collection, resuming,
  threads, history search and output. The points below describe `self` and
  `lists` unless they name profiles.
- **Session**: the CLI attaches to a browser over CDP — the Helium
  browser on `127.0.0.1:9222` by default (override with `--cdp-url` or
  `X_ARCHIVE_CDP_URL`), or a dedicated bctl appliance with
  `--backend=bctl` (see [bctl](#bctl)). It reads
  your x.com cookies (including HttpOnly ones) and, from the X Archive
  extension's storage, the query IDs/features X's web app uses for the
  GraphQL API. On the Helium path the CLI hot-loads the embedded suite
  extension from a cache directory over CDP; its manifest key pins the ID
  across machines. The extension is session-only, so this is repeated each
  run. If an operation was never captured, the CLI opens the relevant x.com
  page (bookmarks or likes) and caches the credentials for 30
  days. No checkout, build, or manual extension install is needed. A
  reachable CDP browser is required; cached credentials are used only when
  the browser cannot be reached.
- **Store**: a profile archive is a SQLite database,
  `$DL_ROOT/x/<handle>/archive.db`, holding every observed
  post (merged by tweet id), the per-timeline scan state, and the learned
  profile — the resumability state travels with the folder. Bookmarks and
  likes keep cumulative SQLite stores, `bookmarks.db` and `likes.db`, under
  `~/.local/state/x-archive/stores/<account-id>/`. `X_ARCHIVE_STATE`
  replaces the `~/.local/state` part. Older `bookmarks.json`, `likes.json`,
  and `folders.json` files are imported on first open and renamed with a
  `.migrated` suffix after commit. XSH refuses symbolic links for these files
  and the database. An import failure rolls back rows and the schema marker.
  Empty tables can remain. Each subsequent page or folder update runs in
  one SQLite transaction. The Node store adapter reads one JSON record per
  line from `x-archive/collection.xsh`. For cumulative exports, `x-archive/export.xsh`
  reads posts, folders and scan state from a single read-only snapshot. It
  emits a header and one post with its media plan per line. The adapter validates the account
  and counts before publishing JSON. If any sort key is missing or outside
  printable ASCII, Node applies the original locale comparison to all rows
  in insertion order. This preserves ties until XSH supports that comparison.
- **Media**: `x-archive/media.xsh` keeps original attachment positions, chooses
  the highest-bitrate MP4 and gives quoted files distinct names.
  `x-profile/publish.xsh` checks for existing files, assigns missing jobs to
  up to four slots and reports progress and final counts. Node launches one
  `x-profile/download.xsh` process per slot and stops blocked reads on
  interruption. Each worker uses the profile archiver’s public HTTP transfer
  code and stages one file at a time under `media/`. The publisher renames
  completed downloads and atomically updates `media-index.json` with sorted
  digest keys before reusing a slot. Before reusing a peer, it verifies the staged hardlink itself
  and rejects symlinks. `x-archive/manifest.xsh`
  matches results by filename and returns entries in export order.
- **Seeding**: on each run the CLI seeds bookmarks and likes from any legacy
  extension IndexedDB archive still in the browser, by count, so earlier
  extension archives carry over without re-collection. The extension no
  longer writes those databases; fresh installs start from the CLI's own
  store.
- **Media**: fetched over plain HTTPS (photos, best-bitrate MP4s, quoted
  post media included) with the archive's own filenames, skipping files
  already on disk, and verified (HTTP 200, non-text content type, min
  size) before landing. `media-index.json` maps each file's SHA-256 to its
  name, so identical media is hard-linked instead of stored twice.

## Interrupting a run

Ctrl-C stops gracefully: the current page finishes or the current media file is
discarded, partial media is cleaned up, and the archive is exported from what
was saved. No further targets are started and the exit code is 130. SIGTERM and
SIGHUP stop a profile archive the same way. Re-running
resumes from the saved checkpoints. A second Ctrl-C forces an immediate exit.

## Media size limit

By default `x` saves only media files up to 16 MB. A skipped file's path stays
in the archive data (`posts.json` and `archive.db`), so raising the limit on a
later run can fetch it without losing the post or its media URL. Skipped files
are reported in the summary and under `media.skipped` in `debug.json`; they are
not counted as download failures.

Downloads stream into a temp directory and are moved into `media/` atomically
only after they pass validation. When the server reports `Content-Length`, an
oversized file is skipped before any body bytes are read; otherwise the partial
download is discarded as soon as it passes the limit.

`--max-media-size` accepts bytes or a B/K/M/G suffix (`16MB`, `500KB`, `0` for
unlimited).

## bctl

`--backend=bctl` runs the collection against a dedicated bctl appliance
instead of everyday Helium — for unattended or background runs (idle
machine, overnight) without keeping the daily browser open with a debug
port:

```sh
bctl profile login xarchive       # once: sign in to x.com in the appliance
x download self --backend=bctl
```

One manual sign-in is all; `x` launches or reuses the session (profile
and session both default to `xarchive`, `--session=NAME` or
`X_ARCHIVE_SESSION` to override), reads the X session cookies from the
guest over CDP and collects exactly as on the Helium path. For `self` and
`lists` the appliance never needs x.com access during a collection; GraphQL and
media stay host-HTTPS. A profile download asks X from the guest's own tab, so there
the guest must reach x.com. The appliance holds the signed-in session between
runs. Stop the session
when you are done with `bctl down xarchive`.

The appliance has no extension and no access to your Helium profile, so:

- seeding from Helium's IndexedDB is skipped (the local store is used),
- credentials come from the credential cache seeded by any normal Helium
  run (seeded by `x download self` on the Helium backend; reused for 30
  days). Without a cache the run fails with the remedy; the appliance
  cannot capture fresh ones,
- a signed-out or unreachable appliance fails fast with the sign-in instruction.

Prerequisites: `bctl` on PATH (or `X_ARCHIVE_BCTL=/path/to/bctl`), a
working Nanos runtime (`bctl doctor` passes), and the one-time sign-in.
X may treat the appliance as a new device and ask for verification; do
the sign-in by hand and confirm it sticks before relying on overnight
runs. `X_ARCHIVE_BACKEND=bctl` and `X_ARCHIVE_CDP_URL=URL` (attach to an
already-minted endpoint instead of launching) are supported.

## Render saved bookmarks or likes offline

From the repository root, run the following with `folder` set to the directory
containing `bookmarks.json` or `likes.json`. The renderer needs no browser or
Node. If both files exist, it selects likes first. Use `text-only` instead of
`media` to omit galleries.

```sh
xsh/run x-archive/render.xsh "$folder" "$folder/archive.html" media
```

The renderer reads the local media manifest and optional `debug.json`. It
atomically replaces the destination and prints the post and byte counts as
JSON. The Node exporter calls this same renderer.

## Notes

- The CLI inherits the old extension's archive format and update semantics
  (`x-archive/render.xsh`, export folders, `debug.json`). Collection and export
  of bookmarks and likes now happen only here.
  Profile stores written before the per-folder SQLite store landed live
  under `~/.local/state/x-archive/stores/<account>/profile/<target>/` and
  are no longer read.
- `X_ARCHIVE_DEBUG=1` prints the URL (no secrets) and HTTP status of
  each GraphQL call for API-drift debugging.
- The state dir holds the credential cache and cumulative bookmarks and
  likes, which may be private. It does not hold your cookies: those stay
  in the browser.
