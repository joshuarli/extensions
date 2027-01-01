##! Maintain a conversation history across local runs.

use fsutil
use media
use state

## Listing metadata used for both selection and checkpoint coverage.
export type Chat = {id: Str, title: Str, createdMs: Int, updatedMs: Int}
## Time field used for inclusive bounds.
export enum Field: Str { Created = "created", Updated = "updated" }
## Millisecond bounds were parsed from the original CLI timestamps.
export type Window = {field: Field, since: Int?, until: Int?}
## Listing data for one scope, including incomplete or disabled scopes.
export type Listing = {chats: List[Chat], pages: Int, enumerated: Bool}
## One saved chat: its Markdown file plus the metadata that decides refreshes.
export type Entry = {id: Str, title: Str, createdMs: Int, updatedMs: Int, url: Str, file: Str, sha256: Str, media: List[MediaRef]}
## One media file referenced by a saved chat.
export type MediaRef = {id: Str, filename: Str}
## The saved-chat index held in manifest.json.
export type Manifest = {entries: List[Entry]}
## Position in listing order and whether the record replaces an earlier version.
export type Pick = {index: Int, refresh: Bool}
## Distinct eligible records and the count of previously seen listing entries.
export type Selection = {todo: List[Pick], skipped: Int}
## The fields used to decide whether a conversation needs another fetch.
export type Version = {title: Str, updated_ms: Float, digest: Str}

## An account verified against the existing state and manifest.
export type Prepared = {dir: Path, checkpoint: state.State, manifest: Manifest}

proc regular(file: Path) {
  if file.exists(follow_symlinks: false)? and !file.is_file()? { fail f"Expected a regular file at {file}" }
}

pure decode_entry(value: Any) -> Entry? {
  guard let fields = value.require(Map[Any]) else { return null }
  let id = json.get(fields, ["id"], null).require(Str) ?? ""
  let title = json.get(fields, ["title"], null).require(Str) ?? ""
  let created = json.get(fields, ["createdMs"], null).require(Int) ?? 0
  let updated = json.get(fields, ["updatedMs"], null).require(Int) ?? 0
  let url = json.get(fields, ["url"], null).require(Str) ?? ""
  let file = json.get(fields, ["file"], null).require(Str) ?? ""
  let sha256 = json.get(fields, ["sha256"], null).require(Str) ?? ""
  if id == "" or file == "" or sha256 == "" { return null }
  var media: List[MediaRef] = []
  for item in json.get(fields, ["media"], null).require(List[Any]) ?? [] {
    let media_id = json.get(item, ["id"], null).require(Str) ?? ""
    let filename = json.get(item, ["filename"], null).require(Str) ?? ""
    if media_id != "" and filename != "" { media += [MediaRef(id: media_id, filename:)] }
  }
  Entry(id:, title:, createdMs: created, updatedMs: updated, url:, file:, sha256:, media:)
}

## Read the saved-chat index, treating a missing or pre-v2 manifest as empty.
export proc read_manifest(dir: Path) -> Result[Manifest, Error] {
  let path = dir / "manifest.json"
  if !path.exists()? { return Manifest(entries: []) }
  let fields = json.read(path)?.require(Map[Any]) ?? {}
  if json.get(fields, ["version"], null) != 2 { return Manifest(entries: []) }
  var entries: List[Entry] = []
  for item in json.get(fields, ["chats"], null).require(List[Any]) ?? [] {
    guard let entry = decode_entry(item) else { fail f"The archive manifest at {path} is unreadable." }
    entries += [entry]
  }
  Manifest(entries: entries |> sort-by .id)
}

## Account directory and checkpoint after validating the manifest.
export proc prepare(root: Path, expected: Str, current: Str) -> Result[Prepared, Error] {
  if current.trim() == "" or current != expected { fail "The archive account changed." }
  let safe = rx"[^A-Za-z0-9_-]+".replace(current, with: "_")[..80]
  let dir = root / f"chatgpt-{safe}"
  if dir.exists(follow_symlinks: false)? and !dir.is_dir()? { fail "Invalid archive directory" }
  let file = dir / "state.json"
  let manifest = dir / "manifest.json"
  for path in [file, manifest] { regular(path) }
  let checkpoint = state.read(file, current)?
  if manifest.exists()? {
    if json.get(json.read(manifest)?, ["accountId"], null) != current { fail "The manifest belongs to another account." }
  }
  dir.mkdir(parents: true)?
  Prepared(dir:, checkpoint:, manifest: read_manifest(dir)?)
}

## The resume index for a manifest.
export pure index_of(manifest: Manifest) -> Map[Version] {
  var by_id: Map[Version] = {}
  for entry in manifest.entries { by_id[entry.id] = Version(title: entry.title, updated_ms: entry.updatedMs.float(), digest: entry.sha256) }
  by_id
}

## Find one saved chat by id.
export pure find_entry(manifest: Manifest, id: Str) -> Entry? {
  for entry in manifest.entries {
    if entry.id == id { return entry }
  }
  null
}

## Insert or replace one chat, keeping entries sorted by id.
export pure upsert(manifest: Manifest, entry: Entry) -> Manifest {
  var entries: List[Entry] = []
  for saved in manifest.entries {
    if saved.id != entry.id { entries += [saved] }
  }
  entries += [entry]
  Manifest(entries: entries |> sort-by .id)
}

## Publish one chat as clean Markdown and return its manifest entry.
export proc write_chat(dir: Path, chat: Chat, markdown: Str, media: List[media.Pointer]) -> Result[Entry, Error] {
  let name = fsutil.encode_uri_component(chat.id) + ".md"
  let path = dir / name
  fsutil.write_atomic_text(path, markdown, mode: 0o600.clear_bits(fs.umask()?))?
  Entry(id: chat.id, title: chat.title, createdMs: chat.createdMs, updatedMs: chat.updatedMs, url: "https://chatgpt.com/c/" + fsutil.encode_uri_component(chat.id), file: name, sha256: bytes.from_text(markdown).sha256().hex(), media: [MediaRef(id: ref.id, filename: ref.filename ?? "") for ref in media if ref.filename != null])
}

pure covered(chat: Chat, saved: Map[Version]) -> Bool {
  chat.id in saved and !needs_fetch(saved[chat.id], chat.title, chat.updatedMs.float())
}

## A listing entry needs a new version if it is missing, newer, or renamed.
export pure needs_fetch(saved: Version?, title: Str, updated_ms: Float) -> Bool {
  if saved == null { true } else { saved.updated_ms < updated_ms or saved.title != title }
}

## Examine all pages, including changes beyond fully covered pages.
export pure select_chats(saved: Map[Version], chats: List[Chat], window: Window, limit: Int?) -> Result[Selection, Error] {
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

pure checkpoint(previous: state.Checkpoint, listing: Listing, saved: Map[Version], stopped: Bool) -> state.Checkpoint {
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

## The aggregate used to publish a manifest.
export type Summary = {entries: List[Entry], archived: Int, next: state.State}

## Aggregate the saved history once for the manifest and both scope checkpoints.
export proc summarize(prior: state.State, active: Listing, archived: Listing, stopped: Bool, manifest: Manifest) -> Result[Summary, Error] {
  var ids: Map[Bool] = {}
  for chat in archived.chats {
    if find_entry(manifest, chat.id) != null { ids[chat.id] = true }
  }
  let saved = index_of(manifest)
  let next = state.State(account_id: prior.account_id, active: checkpoint(prior.active, active, saved, stopped), archived: checkpoint(prior.archived, archived, saved, stopped))
  Summary(entries: manifest.entries, archived: ids.len(), next:)
}

## Run metadata preserved alongside the summary of the saved records.
export type Details = {createdAt: Str, since: Str?, until: Str?, timeField: Field, media: Media}

pure indent(text: Str, spaces: Str) -> Str {
  text.replace("\n", with: "\n" + spaces)
}

## The manifest document: run metadata, every saved chat, and media outcomes.
export pure manifest_text(summary: Summary, details: Details) -> Result[Str, Error] {
  let header = {format: "chatgpt-archive", version: 2, accountId: summary.next.account_id, createdAt: details.createdAt, since: details.since, until: details.until, timeField: details.timeField, total: summary.entries.len(), archived: summary.archived}
  let prefix = json.encode(header, pretty: true, field_order: ["format", "version", "accountId", "createdAt", "since", "until", "timeField", "total", "archived"])?
  let chat_lines: List[Str] = collect {
    for entry in summary.entries {
      let media = [json.encode({id: ref.id, filename: ref.filename}, pretty: true, field_order: ["id", "filename"])? for ref in entry.media]
      let media_text = if media.is_empty() { "[]" } else { "[\n" + [indent(item, "        ") for item in media].join(",\n") + "\n      ]" }
      yield "    {\n      \"id\": " + json.encode(entry.id)? + ",\n      \"title\": " + json.encode(entry.title)? + ",\n      \"createdMs\": " + f"{entry.createdMs}" + ",\n      \"updatedMs\": " + f"{entry.updatedMs}" + ",\n      \"url\": " + json.encode(entry.url)? + ",\n      \"file\": " + json.encode(entry.file)? + ",\n      \"sha256\": " + json.encode(entry.sha256)? + ",\n      \"media\": " + media_text + "\n    }"
    }
  }
  let chats = if chat_lines.is_empty() { "[]" } else { "[\n" + chat_lines.join(",\n") + "\n  ]" }
  let media = details.media
  let failures = [indent(json.encode(item, pretty: true, field_order: ["id", "error"])?, "      ") for item in media.errors]
  let errors = if failures.is_empty() { "[]" } else { "[\n      " + failures.join(",\n      ") + "\n    ]" }
  let oversized = indent(json.encode(media.oversized, pretty: true)?, "    ")
  let lines = [
    prefix[..prefix.count_chars() - 2] + ",",
    f"  \"chats\": {chats},",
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
  let text = manifest_text(summary, details)?
  let root = fs.open_root(dir)?
  let name: RelPath = p"manifest.json".require()?
  root.write_atomic(name, text, mode: 0o600.clear_bits(fs.umask()?))
}
