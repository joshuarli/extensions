# XSH profile pilot

This pilot is scoped to [Geoffrey Huntley](https://x.com/GeoffreyHuntley),
account 14961859. The XSH programs run without Node or the TypeScript CLI.
The signed-in browser supplies the site session. The archive contains private
viewer-specific data. Keep the directory outside Git and do not publish it.

Use XSH and xsht at 5490e600653dcc7ff29de5d278e29ed51073e8ac and a
local signed-in Chromium CDP endpoint. Build the observer in the sibling
Shadowdriver checkout. On the managed Mac you can substitute
`sh ~/usr/bootstrap/xsh-run aarch64-apple-darwin ~/usr/bootstrap/xsh-runtime.lock`
for `xsh` after checking the revision with `--version`.

```sh
umask 077
d="$HOME/.local/share/dl/x/GeoffreyHuntley-xsh"
mkdir -p "$d"
(cd ../shadowdriver && cargo build --locked --example observe)
driver=../shadowdriver/target/debug/examples/observe
control=http://127.0.0.1:9222
xsh x-profile/download.xsh -- "$d" "$driver" "$control" UserOriginalsTimeline 2
xsh x-profile/download.xsh -- "$d" "$driver" "$control" UserRepliesTimeline 2
xsh x-profile/download.xsh -- "$d" "$driver" "$control" UserRepostsTimeline 2
```

Shadowdriver opens a separate tab for each operation. The observer keeps
the selected request headers in memory and runs same-origin reads.
Use only a trusted local driver and control URL. The child lifetime is
four hours. Rerun after a timeout or login change. Forced interruption
can leave the new tab open.

The last argument bounds additional pages. Repeat the corresponding command
with a larger budget to continue. Each feed locks independently. A page
becomes visible to export when its checkpoint advances after the raw response
is saved. Ctrl-C stops the XSH process. Interrupting before checkpoint publication
leaves the previous checkpoint usable. Rerun the command to resume.
Transport failures stop the run. Each retry opens a fresh tab.
A run pauses for the reported quota reset with three requests left.
On HTTP failure, GraphQL errors, stalls, or unfamiliar data, inspect the
failure and resume from the saved cursor. A zero exit can mean the page
budget ran out. Check each `User*Timeline.json` for `ended`.

## Reconcile missing parents

After all three feeds end, check the reply chains. Any reply in the saved
pages can identify a missing parent by this account, including a reply by
another user. Lookups follow further links from recovered posts.
The driver opens a public status to observe TweetDetail.
Use a small batch first.

```sh
xsh x-profile/download.xsh -- "$d" "$driver" "$control" TweetDetail 5
```

Each lookup saves only the requested ID after checking the author. A
tombstone or empty result for the specific entry writes JSON null in
`parents/<id>.json`. A missing entry or an error stops the run. The command
stops with three requests left in the quota. Repeat after reset and export
again to include recovered posts.
Remove an individual null marker only to request a fresh availability check.
The archive never treats an unavailable reference as a recovered post.

## Compare a historical window

Start with an existing posts.ndjson. Supply a start date and an exclusive
end date up to 31 days later.

```sh
xsh x-profile/search.xsh -- "$d" "$driver" "$control" 2022-03-09 2022-03-10
```

This samples the first Latest page that X sends to Chromium. X returned
HTTP 404 on a separate search fetch. The pilot checks the observed query,
product and numeric author ID, and caches the response under `search/`.
Repeating a window uses that cache. The next export merges any new IDs
after the parent lookups. A sample with `ended false` leaves pagination
open. Even a terminated search cannot establish historical completeness.

## Offline export and media

Run one export at a time. Keep the previous snapshot until its replacement
succeeds. The export preserves post objects and deduplicates by string ID
across pins, conversation modules and tabs. It groups posts by source feed.
A new export includes pages committed since the last pass.

```sh
xsh x-profile/export.xsh -- "$d" >"$d/posts.part" && mv "$d/posts.part" "$d/posts.ndjson"
xsh x-profile/media.xsh -- "$d" 100
xsh x-profile/render.xsh -- "$d" >"$d/archive.part" && mv "$d/archive.part" "$d/archive.html"
```

The media argument bounds new attempts. Zero audits the cache offline.
The media command atomically replaces assets.ndjson with one row per
post and attachment, including the URL and outcome (saved, oversize, failed
or pending). Exit 1 indicates outstanding files or invalid cached media.
The renderer also refuses an oversized local file. Inspect diagnostics and
retry with the same directory.
Original photos, video posters and highest-bitrate MP4s are subject to
the same 16 MB (16,777,216 byte) per-file maximum as the existing CLI.
An oversized attachment retains its URL in the manifest and an entry in
`oversize/`, without a local media file. Re-render after downloading.
The renderer links only local files. The HTML is a snapshot and can be
opened while another feed runs.

## Checks

```sh
(cd x-profile && xsht check . && xsht test)
xsh x-profile/replay.xsh
(cd ../shadowdriver && cargo build --locked --example evaluate)
mkdir -p .work/tmp
TMPDIR="$PWD/.work/tmp" xsh ../shadowdriver/examples/evaluate.xsh -- ../shadowdriver/target/debug/examples/evaluate "file://$d/archive.html" x-profile/tests/archive.js
```

The Shadowdriver example uses a new native Chromium profile. Compare the
reported count and unique IDs with `wc -l < "$d/posts.ndjson"`. Expect
zero scripts and external references. Check that the first image has
decoded when one is available. See the [roadmap](../docs/roadmap.md#xsh-profile-archive)
for the completeness criteria.
