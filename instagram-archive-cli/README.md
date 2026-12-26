# instagram-archive-cli

Terminal CLI that archives Instagram posts, reels, and saved collections. It
uses `instagram-client-core` for the browser session and request policy and
`instagram-archive-core` for parsing, completion, and site rendering.

## Usage

```
pnpm dl ig <command> [options] [@username ...]
```

| Command | Meaning |
| --- | --- |
| `scan` | Record profile, tagged, or saved membership. `--saved [@username]` targets a profile's Saved tab; `--tagged @username` targets its Tagged tab. |
| `get` | Download missing media for recorded posts. |
| `update` | Scan known collections, then download missing media. |
| `build` | Render the static site. |
| `compact` | Hard-link identical media across collections. Runs offline and can be resumed. |
| `info` | Summarize the archive. |
| `following` | Print the logged-in account's following list. |

Options: `--saved`, `--tagged`, `--out DIR`, `--media-dir DIR`, `--pause-ms N`,
`--max-media-size SIZE`, `--limit N`, `--expected-account-id ID`, `--resume`,
`--backend`, `--session`, `--cdp-url`, `--help`, `--version`. Run
`pnpm dl ig --help` for the full text.

The default backend attaches to Helium on `127.0.0.1:9222`. Sign in to Instagram
once in that browser. No cookies, tokens, or headers are written to disk.

### One account per archive

`scan`, `get` and `update` verify the signed-in account before opening the archive
for mutation, and verify the expected owner again under the archive lock. A new,
empty archive records only the opaque account ID in `archive.db` at its first
valid account-authenticated write. Later commands refuse an account mismatch
before recording posts, modifying media or clearing a parked job.

An existing archive with content or legacy collection/job markers but no recorded
owner is ambiguous, even if a marker is a symlink or orphaned file. No account
is inferred from the collection's username, directory name or current browser.
Connected commands require a regular `archive.db` file if one exists; a
symlinked database leaf is refused. A deliberately selected archive root
directory may itself be reached via a symlink. Online commands also refuse a
symlinked or nonregular parked-job file rather than reading it. The archive
lock serializes cooperating commands; these path/identity checks are not a
guarantee against a hostile concurrent filesystem replacement.
If you know its original owner ID, explicitly bind it on the next online write:

```
pnpm dl ig scan --saved --out /path/to/archive --expected-account-id KNOWN_OWNER_ID
```

This verifies the supplied ID against the actual connected account. If you
cannot establish the original account, keep that archive offline and choose a
new `--out`. Do not change the signed-in account during a running command; the
identity guard qualifies connection admission, not a continuous browser account
monitor. On an owned archive, `following` also requires the matching account;
on an unbound archive it may list the current account as before, without creating,
migrating or binding any storage. Supplying `--expected-account-id` to
`following` checks the connection but never binds it.

To archive a profile's Saved tab, pass the profile with `--saved`:
`pnpm dl ig update --saved @example_saved_profile`. Without a target, `--saved` uses
the signed-in account's own saved posts, stored as `@account-saved`. If Instagram
shows another page instead of a Saved tab, the job parks and nothing is recorded.
`update` without a target rescans every stored collection, whatever its kind.

To archive the posts where a profile was tagged, pass it with `--tagged`:
`pnpm dl ig update --tagged @example_tagged_profile`. Tagged posts live in their own
`@username-tagged` collection and keep the author's username, so they are
distinct from the profile's own posts in `@username`. The rendered pages label
each post as a tagged post and the data JSON records the collection kind.

## Pacing

`scan` waits between timeline pages and `get` waits between posts, 1500 ms by
default (`--pause-ms N`; 0 disables). Requests are serial: one post and one
media file at a time.

## Storage and resume

The archive root is `$DL_ROOT/ig` (`~/.local/share/dl/ig` when unset). Set
`INSTAGRAM_ARCHIVE_DOWNLOADS` or pass `--out DIR` to select another root.
`archive.db` stores posts in capture order, collection membership, and scan
checkpoints. Each archive root accepts one writing command at a time. A scan
commits each page and its cursor together. Resolved media
and completion updates touch only the affected post. Replayed scan pages keep
existing records and their resolved media.

Collections live in `@username/`, `@username-tagged/`, or `@username-saved/`.
Their `media/` directories hold photos and videos. `build` generates the root
index and each collection's HTML and JSON. Pass the same relative
`--media-dir` to downloads, builds, and compaction if you use a custom path.

Stop older Instagram CLI processes before upgrading. The first archive command
imports legacy `state.json` and `records.jsonl` into SQLite in one transaction.
The original files stay in place as a snapshot and receive no further updates.
Offline commands retain the unowned version-1 schema; the first admitted online
binding atomically records the ID and moves to schema version 2. Existing
posts, membership, checkpoints and media are preserved. Older CLI binaries
refuse version 2; upgrade before using a bound archive.
Run `pnpm dl ig build` to refresh the HTML and move any legacy `images/`
directory to `media/`. A collection with both directories reports a conflict
and keeps both intact.

Run `pnpm dl ig compact` to deduplicate existing photos and videos by SHA-256.
New media joins the same index as it downloads. Matching files on the same
filesystem share storage through hard links when the filesystem supports
them. Paths and offline links stay valid, and removing one name leaves the
other names usable. Keep other tools from writing the archive during
compaction. Replace a file with a new file if you edit it so the other links
keep their original bytes.

Archives created before the layout was flattened still use
`<out>/ig-<account-id>/collections/<name>/`. Move each `<name>` folder to
`<out>/@<name>/` once, then re-run `build`.

## Parking

A rate limit, login redirect, checkpoint, account warning, or unrecognized
response parks the whole job: the CLI writes `<out>/job.json` with the reason,
operation, collection, last completed shortcode, and time. Later runs refuse to
start until `--resume` is passed. Ctrl-C stops after the current post or media
file, keeps what was saved, and terminates by SIGINT (shell status 130).

## Media

Media URLs come from the post's embedded Relay web-info state, not from page
thumbnails, so avatars and recommended posts are never archived. Images and
standard video URLs are signed and fetched without the session cookies, which
the browser never sends to the media hosts either.
For video posts the CLI first tries the authenticated DASH manifest and muxes
the selected video and audio tracks with ffmpeg. When that endpoint is
unavailable, it uses the standard URL. A mux failure records the file as failed
without parking the archive.

## Media size limit

By default the CLI saves only media up to 512 MB. `--max-media-size` accepts
bytes or a B/K/M/G suffix (`512MB`, `500KB`, `0` for unlimited). When the server
reports `Content-Length`, an oversized file is skipped before any body bytes
are read; otherwise the stream is discarded as soon as it passes the cap.
Skipped files are reported in the summary, are not written to disk, and stay
unfinished so raising the limit on a later run can fetch them.

## Parity

The scan path was compared against Python `ig` on 2026-11-25 using the same
signed-in browser over `--backend cdp --cdp-url http://127.0.0.1:9222`. Both
implementations recorded 123 posts from the same profile. Identity, membership,
order, post types, media URL paths, and dimensions matched. Audio presence and
duration were not compared because Instagram no longer serves the v1
media-info endpoint used by the Python DASH path.

## Tests

```
pnpm exec vitest run instagram-archive-cli --maxWorkers=1
```
