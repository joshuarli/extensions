# chatgpt-archive-cli

Terminal CLI that archives ChatGPT conversations to the local filesystem. It
uses the domain logic in the sibling `chatgpt-archive-core` package and the
shared terminal shell in `lib/cli.ts`; all ChatGPT requests are made by
`fetch` inside an already signed-in `https://chatgpt.com/*` page reached over
CDP.

## Usage

```
pnpm dl chatgpt download [options]
pnpm dl chatgpt dedup [--out DIR]
```

`download` takes the options below. `dedup` runs in XSH without Node or a browser. It streams each account’s `records.jsonl` and stages private node, version and quarantine indexes beside it. Only a completed scan replaces each index. The input stays unchanged. Mapping references are ordered by key and JSON formatting can differ from the TypeScript reference. The test reconstructs each version and checks the node hashes.

| Option | Meaning |
| --- | --- |
| `--since ISO` | Only archive chats at or after this inclusive ISO-8601 timestamp. |
| `--until ISO` | Only archive chats at or before this inclusive ISO-8601 timestamp. |
| `--time-field created\|updated` | Which chat timestamp the range compares (default `updated`). |
| `--out DIR` | Downloads root (default `$DL_ROOT/chatgpt`, or `CHATGPT_ARCHIVE_DOWNLOADS`). |
| `--include-archived` | Include the Archived section alongside active chats. |
| `--no-media` | Skip media downloads; only conversation JSON is archived. |
| `--max-media-size SIZE` | Largest media file to save (default 16MB; `0` disables). SIZE is bytes or B/KB/MB/GB. Oversized files stay referenced in the records but are not written. |
| `--limit N` | Write at most *N* new records in this run, for timeboxed spikes. |
| `--backend helium\|bctl` | `helium` (default) attaches to a local Helium instance; `bctl` uses a dedicated session. |
| `--session NAME` | bctl session name (default `chatgpt-archive`, or `CHATGPT_ARCHIVE_SESSION`). |
| `--cdp-url URL` | Attach to an existing CDP endpoint instead of the default `http://127.0.0.1:9222` or a bctl session. |
| `--help`, `-h` | Show the full usage text. |
| `--version`, `-v` | Print the version. |

`CHATGPT_ARCHIVE_BACKEND`, `CHATGPT_ARCHIVE_SESSION`, `CHATGPT_ARCHIVE_CDP_URL`
and `CHATGPT_ARCHIVE_BCTL` override the corresponding defaults.

### Browser and sign-in

The default backend attaches to Helium's debugging port on
`http://127.0.0.1:9222`. Start Helium with remote debugging enabled and sign in
to chatgpt.com once in that browser. The CLI reuses an open
`https://chatgpt.com/*` tab, or opens one if none exists. If the page is not
signed in, the run fails with a clear message. Use `--cdp-url` to attach to a
different endpoint, or `--backend bctl` for a dedicated session.

ChatGPT traffic goes through the browser page (`fetch` with
`credentials: "include"`). `chatgpt-client-core` owns that connection and the
request policy: it checks the signed-in account against the existing archive
when exactly one account is saved, re-reads the session once on a 401 or 403,
and backs off on 429 or 5xx responses. A changed session shape or account stops
the run before any conversation is fetched. No cookies or access tokens are
written to disk, and the manifest records only the account id.

### Timeframe semantics

`--since` and `--until` are inclusive ISO-8601 timestamps compared against the
field chosen by `--time-field` (`updated` by default). They are applied to
conversation metadata before the full conversation is fetched, so a narrow
range avoids most record requests. A chat created before `--since` is still
archived when its update time falls inside the range. Both bounds are
optional.

### Resume and layout

Each account archives to a stable `DIR/chatgpt-<account-id>/`:

- `records.jsonl` — one encoded `ArchivedRecord` per line, append-only.
  Readers keep the newest line per id, so a chat updated since it was saved
  appends a new version rather than rewriting history.
- `nodes.jsonl`, `versions.jsonl`, and `quarantine.jsonl` — written by `dedup`:
  unique message nodes keyed by content hash, one line per record version
  referencing them, and any lines that could not be decoded.
- `media/` — downloaded media files, one per referenced file id, shared by
  every run.
- `state.json` — per-scope scan checkpoints (`complete` and pages `scanned`),
  written atomically at the end of each run.
- `manifest.json` — rewritten at the end of each run from what was saved,
  including `sha256OfRecords` of the records file and a `media` object with
  `downloaded`, `failed`, `skipped`, `errors` and `oversized`.

On a rerun, the CLI skips saved ids, appends missing ones, and appends a new
line for any chat whose update time or title changed. `state.json` records
which lists were scanned completely. The CLI scans each included list again
on later runs because new or changed chats can follow an unchanged page.
Repeat a `--limit` run on any later day to continue where it stopped. The
folder never changes with the date. Records from older
`chatgpt-YYYY-MM-DD/` folders under the same root are imported into the
account folder on its first run. No file is ever truncated. `manifest.json`'s
`archived` count is only meaningful when `--include-archived` was passed.

Press Ctrl-C once to stop after the current record or media file: saved
records, media and state are kept, `manifest.json` is rebuilt from what was
saved, no further work starts, and the run exits 130. A second Ctrl-C forces
an immediate exit. Rerunning resumes from the saved state.

### Media

By default the CLI also downloads media referenced by the archived records.
It extracts `file-service://<id>` pointers (including object `asset_pointer`
values) and `library_file_id` references from `message.metadata.content_references`,
then requests `GET /backend-api/files/{id}/download` through the signed-in
browser page. XSH writes a private file in a unique staging directory and
hard-links it to `media/<sanitized-name>-<hash>.bin` only after checking the
complete response. A pre-existing `.part` file is left alone. Existing
complete files are skipped and never overwritten, and up to four downloads run
at once.

Files larger than `--max-media-size` are skipped before landing: the id is
listed under `media.oversized` in `manifest.json` and the reference stays in
`records.jsonl`, so raising the limit on a later run fetches it. Empty bodies
and JSON error bodies are treated as failures rather than media.

Downloads are **best-effort**: an individual failure never fails the archive.
Failures are recorded in `manifest.json` as `{ "id": "…", "error": "…" }` and
include library files that no longer resolve, expired or rotated download
links, and non-2xx responses from the endpoint. The bytes are not interpreted,
so a non-image response can still be stored as a `.bin` file if the endpoint
returns it without an error status; a human should verify the files when a
record had unusual attachments. Pass `--no-media` to skip the whole step. No
cookies, access tokens or request headers are written to disk; filenames are
derived from file ids and optional pointer file names only.

## Design

- `chatgpt/main.xsh` dispatches every public ChatGPT command. It handles
  option syntax errors before launching Node. `chatgpt/command.xsh` validates
  download flags, the time field and media sizes. It converts calendar
  dates and ISO timestamps with explicit offsets to milliseconds, retaining
  the original text. It also converts safe decimal record limits, including
  scientific notation. The direct Node entry point uses the same parser
  through `chatgpt/options.xsh`.
- `src/args.ts` checks the resulting JSON. It uses JavaScript for local wall
  times, other dates the native calendar cannot parse, and numeric syntax
  or ranges outside the native conversion. This preserves the original CLI
  behavior, including timestamp errors taking precedence over size and limit
  errors.
- `src/backend.ts` — `createBackendResolver` configured for this CLI.
- `src/browser.ts` — CDP attach/page discovery and the `ChatgptTransport`
  implementation backed by in-page `fetch`, including `getBytes` for media.
- `chatgpt/page.xsh` normalizes active and archived listing rows and computes
  the next offset. The CLI uses the SDK for input outside XSH JSON limits,
  unsupported timestamps and malformed data so errors retain row positions.
  The host handles requests and the stop callback.
- `src/download.ts` — listing, conversation retrieval, progress phases
  (`session`, `list active`, `list archived`, `records`, `media`, `manifest`)
  and the final summary.
- `chatgpt/plan-media.xsh` reads the saved records line by line, keeps the
  first filename for each attachment across versions, and emits one JSON job
  per line. The disk-backed store stops the planner on cancellation.
- `chatgpt/batch-media.xsh` assigns up to four attachments at once, checks
  for existing files, publishes each complete body and sorts failures and
  oversized IDs for the manifest. The host passes each response to the
  same process with a length header, limiting oversized bodies to the first
  2,048 bytes. Each slot waits for a receipt before taking another job.
  `lib/xsh-tool.ts` manages the process and receipt ordering for both X and
  ChatGPT. The in-memory tests retain the previous scheduler as a reference.
- `chatgpt/summarize.xsh` builds the manifest and checkpoint from the latest
  valid records, coverage for both scopes and a hash of every byte in the history.
  This includes an interrupted
  UTF-8 sequence, which previously hashed as a replacement character in Node.
  If the file length changes during the scan, the command stops before publishing.
  XSH atomically replaces the private manifest first, returns counts and the
  final progress and terminal summaries, then
  atomically replaces the checkpoint. If the second write fails, the manifest
  stays published and the next run resumes from the previous checkpoint.
  Run only one writer per account.
- `src/storage.ts` checks the returned counts and reports manifest progress
  even if checkpoint publication fails. The command prints the final summaries
  only after both writes succeed.
- `chatgpt/prepare.xsh` selects the account folder and checks the checkpoint and
  manifest before importing daily archives. A conflicting account ID stops the
  download even when both IDs map to the same folder. Only a missing checkpoint
  permits import. Repeating an interrupted import preserves existing records.
- `chatgpt/append.xsh` receives the listings, time window and limit in one
  length-prefixed frame. It indexes the latest saved metadata per ID and
  requests one listing position at a time. Only in-range entries participate
  in deduplication. The host returns a length-prefixed JSON body or a zero
  length to stop. An unexpected EOF fails the run.
  XSH hashes a canonical copy, preserves the original body’s key order and
  checks the previous line ending under the file lock. Each next request
  confirms the preceding append. The final reply counts written, refreshed
  and skipped records. An unconfirmed write stops the run before manifest
  and checkpoint publication, even during interruption.
- `chatgpt/accounts.xsh` reads account IDs from local manifests before download.
  It skips daily archives and directory symlinks. A malformed manifest stops
  the scan so a partial list cannot select the wrong account.
- `src/main.ts` — importable command entry point; `src/cli.ts` is the process wrapper.
- Interrupt control and media size parsing are shared with the X CLI through
  `lib/cli.ts` and `lib/media.ts`.

## Tests

```
pnpm exec vitest run chatgpt-archive-cli --maxWorkers=1
```

The tests cover flag parsing, append-only resume with an in-memory filesystem,
timeframe/archived selection with a fake archive, and media extraction,
skip-existing, atomic writes, failure reporting, concurrency and `--no-media`
with fake transport and fake filesystem. `test/parity.test.ts` covers
checkpointed listing, refresh of changed chats, cross-day resume and legacy
import, cooperative interruption, and the media size cap. They do not contact
the network or launch a browser.
