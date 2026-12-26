# XSH profile pilot

This pilot is scoped to [Geoffrey Huntley](https://x.com/GeoffreyHuntley),
account 14961859. The XSH programs run without Node or the TypeScript CLI.
The signed-in browser supplies the site session. The archive contains private
viewer-specific data. Keep the directory outside Git and do not publish it.

Use XSH and xsht at 5490e600653dcc7ff29de5d278e29ed51073e8ac, native
agent-browser 0.45.1 and a local signed-in Chromium CDP endpoint. From the
Extensions root, set up a private directory and a dedicated browser tab.
On the managed Mac you can substitute
`sh ~/usr/bootstrap/xsh-run aarch64-apple-darwin ~/usr/bootstrap/xsh-runtime.lock`
for `xsh` after checking the revision with `--version`.

```sh
umask 077
d="$HOME/.local/share/dl/x/GeoffreyHuntley-xsh"
mkdir -p "$d"
s=$(agent-browser session id --scope worktree --prefix hunt)
agent-browser --session "$s" --cdp 9222 tab new https://x.com/GeoffreyHuntley
xsh x-profile/download.xsh -- "$d" "$s" UserOriginalsTimeline 2
agent-browser --session "$s" open https://x.com/GeoffreyHuntley/with_replies
xsh x-profile/download.xsh -- "$d" "$s" UserRepliesTimeline 2
agent-browser --session "$s" open https://x.com/GeoffreyHuntley/reposts
xsh x-profile/download.xsh -- "$d" "$s" UserRepostsTimeline 2
```

Wait for each timeline to load before starting its command. Only navigate
the dedicated tab. The browser request log contains secrets. The collector
reads it in memory and sends a same-origin fetch expression on stdin.
Keep this session on X until the runs end. Reload the relevant tab in a
fresh session if the request has aged out or login changed.

The last argument bounds additional pages. Repeat the corresponding command
with a larger budget to continue. Each feed locks independently. A page
becomes visible to export when its checkpoint advances after the raw response
is saved. Ctrl-C stops the XSH process. Interrupting before checkpoint publication
leaves the previous checkpoint usable. Rerun the command to resume.
Requests share a browser lock. Two retries cover browser transport failures.
A run pauses for the reported quota reset with three requests left.
On HTTP failure, GraphQL errors, stalls, or unfamiliar data, inspect the
failure and resume from the saved cursor. A zero exit can mean the page
budget ran out. Check each `User*Timeline.json` for `ended`.

## Reconcile missing parents

After all three feeds end, check the reply chains. Any reply in the saved
pages can identify a missing parent by this account, including a reply by
another user. Lookups follow further links from recovered posts.
Open a public status in the dedicated session to observe TweetDetail.
Use a small batch first.

```sh
agent-browser --session "$s" open https://x.com/GeoffreyHuntley/status/1890689341917155474
xsh x-profile/download.xsh -- "$d" "$s" TweetDetail 5
```

Each lookup saves only the requested ID after checking the author. A
tombstone or empty result for the specific entry writes JSON null in
`parents/<id>.json`. A missing entry or an error stops the run. The command
stops with three requests left in the quota. Repeat after reset and export
again to include recovered posts.
Remove an individual null marker only to request a fresh availability check.
The archive never treats an unavailable reference as a recovered post.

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
