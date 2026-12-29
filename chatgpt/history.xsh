##! Maintain a conversation history across local runs.

use canonical
use fsutil
use record
use state
use store

## Listing metadata used for both selection and checkpoint coverage.
export type Chat = {id: Str, title: Str, createdMs: Int, updatedMs: Int}
## Time field used for inclusive bounds.
export enum Field: Str { Created = "created", Updated = "updated" }
## Millisecond bounds were parsed from the original CLI timestamps.
export type Window = {field: Field, since: Int?, until: Int?}
## Listing data for one scope, including incomplete or disabled scopes.
export type Listing = {chats: List[Chat], pages: Int, enumerated: Bool}
## An account verified against the existing state and manifest.
export type History = {dir: Path, checkpoint: state.State, saved: Map[record.Version], undecodable: Int}
## Position in listing order and whether the record replaces an earlier version.
export type Pick = {index: Int, refresh: Bool}
## Distinct eligible records and the count of previously seen listing entries.
export type Selection = {todo: List[Pick], skipped: Int}

proc regular(file: Path) {
  if file.exists(follow_symlinks: false)? and !file.is_file()? { fail f"Expected a regular file at {file}" }
}

proc import_legacy(root: Path, target: Path, existing: Map[record.Version]) {
  var seen: Map[Bool] = {}
  for dir in root.glob("chatgpt-*")? |> sort {
    continue when !rx"^chatgpt-\d{4}-\d{2}-\d{2}$".matches(dir.name()) or !dir.is_dir()?
    let path = dir / "records.jsonl"
    continue when !path.exists()? or !path.is_file()?
    var lines: Map[Str] = {}
    var order: List[Str] = []
    for raw in path.bytes_lines()? {
      let line = raw.decode_lossy()
      let item = record.decode(line)
      continue when item == null
      continue when item.id in existing or item.id in seen
      if item.id not in lines { order += [item.id] }
      lines[item.id] = line
    }
    for id in order {
      store.append(target, lines[id])
      seen[id] = true
    }
  }
}

## Index the last valid version of each conversation, ignoring torn lines.
export proc scan(path: Path) -> Result[record.Scan, Error] {
  regular(path)
  var by_id: Map[record.Version] = {}
  var undecodable = 0
  if path.exists()? {
    for raw in path.bytes_lines()? {
      let line = raw.decode_lossy()
      continue when line == ""
      let item = record.decode(line)
      if item == null { undecodable += 1 } else { by_id[item.id] = record.version_of(item) }
    }
  }
  record.Scan(by_id:, undecodable:)
}

## Account directory and checkpoint after first-run imports.
export type Prepared = {dir: Path, checkpoint: state.State}

## Validate the account before creating a directory or importing any legacy data.
export proc prepare(root: Path, expected: Str, current: Str) -> Result[Prepared, Error] {
  if current.trim() == "" or current != expected { fail "The archive account changed." }
  let safe = rx"[^A-Za-z0-9_-]+".replace(current, with: "_")[..80]
  let dir = root / f"chatgpt-{safe}"
  if dir.exists(follow_symlinks: false)? and !dir.is_dir()? { fail "Invalid archive directory" }
  let file = dir / "state.json"
  let records = dir / "records.jsonl"
  let manifest = dir / "manifest.json"
  for path in [file, records, manifest] { regular(path) }
  let checkpoint = state.read(file, current)?
  if manifest.exists()? {
    if json.get(json.read(manifest)?, ["accountId"], null) != current { fail "The manifest belongs to another account." }
  }
  dir.mkdir(parents: true)?
  if !file.exists()? {
    import_legacy(root, records, scan(records)?.by_id)
  }
  Prepared(dir:, checkpoint:)
}

## Load saved versions for local selection and checkpoint coverage.
export proc resume(root: Path, expected: Str, current: Str) -> Result[History, Error] {
  let account = prepare(root, expected, current)?
  let index = scan(account.dir / "records.jsonl")?
  History(dir: account.dir, checkpoint: account.checkpoint, saved: index.by_id, undecodable: index.undecodable)
}

pure covered(chat: Chat, saved: Map[record.Version]) -> Bool {
  chat.id in saved and !record.needs_fetch(saved[chat.id], chat.title, chat.updatedMs.float())
}

## Examine all pages, including changes beyond fully covered pages.
export pure select_chats(saved: Map[record.Version], chats: List[Chat], window: Window, limit: Int?) -> Result[Selection, Error] {
  var seen: Map[Bool] = {}
  var todo: List[Pick] = []
  var skipped = 0
  for index in range(chats.len()) {
    let chat = chats[index]
    if chat.id in saved { skipped += 1 }
    let at = if window.field == Created { chat.createdMs } else { chat.updatedMs }
    continue when window.since != null and at < window.since
    continue when window.until != null and at > window.until
    continue when chat.id in seen
    seen[chat.id] = true
    continue when covered(chat, saved)
    if limit == null or todo.len() < limit { todo += [Pick(index:, refresh: chat.id in saved)] }
  }
  Selection(todo:, skipped:)
}

## Keep the body in its original key order while hashing a canonical copy.
export pure encode_record(chat: Chat, source: Str) -> Result[Str, Error] {
  if "\n" in source or "\r" in source { fail "Expected a single conversation body." }
  let digest = bytes.from_text(canonical.encode(record.decode_json(source)?)?).sha256().hex()
  let url = "https://chatgpt.com/c/" + fsutil.encode_uri_component(chat.id)
  let header = {format: "chatgpt-archive-record", version: 1, id: chat.id, title: chat.title, createdMs: chat.createdMs, updatedMs: chat.updatedMs, url, recordSha256: digest}
  let prefix = json.encode(header, field_order: ["format", "version", "id", "title", "createdMs", "updatedMs", "url", "recordSha256"])?
  prefix[..prefix.count_chars() - 1] + ",\"record\":" + source + "}"
}

## Write one complete version. Earlier lines, including a torn tail, stay unchanged.
export proc append(history: History, current: Str, chat: Chat, body: Any) {
  if history.checkpoint.account_id != current { fail "The archive account changed." }
  store.append(history.dir / "records.jsonl", encode_record(chat, json.encode(body)?)?)
}

pure checkpoint(previous: state.Checkpoint, listing: Listing, saved: Map[record.Version], stopped: Bool) -> state.Checkpoint {
  var complete = listing.enumerated and !stopped
  for chat in listing.chats {
    if !covered(chat, saved) { complete = false; break }
  }
  state.Checkpoint(complete:, scanned: previous.scanned + listing.pages.float())
}

## Counts and safe error summaries for the local media manifest.
export type Failure = {id: Str, error: Str}
## Media outcomes for this run.
export type Media = {downloaded: Int, failed: Int, skipped: Int, errors: List[Failure], oversized: List[Str]}
proc length(path: Path) -> Result[UInt?, Error] {
  if !path.exists()? { return null }
  with file = fs.open_file(path)? { file.size()? }
}

## Aggregate the saved history once for the manifest and both scope checkpoints.
export type Summary = {index: record.Scan, archived: Int, digest: Str, next: state.State}

## Include every record version and torn line in the digest, but only valid IDs in coverage.
export proc summarize(dir: Path, prior: state.State, active: Listing, archived: Listing, stopped: Bool) -> Result[Summary, Error] {
  let path = dir / "records.jsonl"
  let before = length(path)?
  let index = scan(path)?
  var ids: Map[Bool] = {}
  for chat in archived.chats { if chat.id in index.by_id { ids[chat.id] = true } }
  let digest = if path.exists()? { hash.digest_file(path, "sha256")?.hex() } else { b"".sha256().hex() }
  if length(path)? != before { fail "Archive length changed during finalization." }
  let next = state.State(account_id: prior.account_id, active: checkpoint(prior.active, active, index.by_id, stopped), archived: checkpoint(prior.archived, archived, index.by_id, stopped))
  Summary(index:, archived: ids.len(), digest:, next:)
}

## Run metadata preserved alongside the summary of the saved records.
export type Details = {createdAt: Str, since: Str?, until: Str?, timeField: Field, media: Media}

pure indent(text: Str, spaces: Str) -> Str {
  text.replace("\n", with: "\n" + spaces)
}

## Preserve the reference key order at each nesting level and the final newline.
export pure manifest(summary: Summary, details: Details) -> Result[Str, Error] {
  let header = {format: "chatgpt-archive", version: 1, accountId: summary.next.account_id, createdAt: details.createdAt, since: details.since, until: details.until, timeField: details.timeField, total: summary.index.by_id.len(), archived: summary.archived, sha256OfRecords: summary.digest}
  let prefix = json.encode(header, pretty: true, field_order: ["format", "version", "accountId", "createdAt", "since", "until", "timeField", "total", "archived", "sha256OfRecords"])?
  let media = details.media
  let failures = [indent(json.encode(item, pretty: true, field_order: ["id", "error"])?, "      ") for item in media.errors]
  let errors = if failures.is_empty() { "[]" } else { "[\n      " + failures.join(",\n      ") + "\n    ]" }
  let oversized = indent(json.encode(media.oversized, pretty: true)?, "    ")
  let lines = [
    prefix[..prefix.count_chars() - 2] + ",",
    "  \"media\": {",
    f"    \"downloaded\": {media.downloaded},",
    f"    \"failed\": {media.failed},",
    f"    \"skipped\": {media.skipped},",
    f"    \"errors\": {errors},",
    f"    \"oversized\": {oversized}",
    "  }",
    "}",
  ]
  lines.join("\n") + "\n"
}

## Publish a complete manifest before advancing either listing checkpoint.
export proc publish_manifest(dir: Path, summary: Summary, details: Details) -> Result[Unit, Error] {
  let media = details.media
  if media.downloaded < 0 or media.failed < 0 or media.skipped < 0 { fail "Invalid archive media counts." }
  let text = manifest(summary, details)?
  let root = fs.open_root(dir)?
  let name: RelPath = p"manifest.json".require()?
  root.write_atomic(name, text, mode: 0o600.clear_bits(fs.umask()?))
}

## Finalize from stored versions, never the number of attempted downloads.
export proc finish(history: History, current: Str, active: Listing, archived: Listing, field: Field, since: Str?, end_at: Str?, created: Str, media: Media, stopped: Bool) -> Result[record.Scan, Error] {
  if history.checkpoint.account_id != current { fail "The archive account changed." }
  let summary = summarize(history.dir, history.checkpoint, active, archived, stopped)?
  publish_manifest(history.dir, summary, Details(createdAt: created, since:, until: end_at, timeField: field, media:))
  state.write(history.dir / "state.json", summary.next)
  summary.index
}
