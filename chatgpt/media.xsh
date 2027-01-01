##! Plan media from saved conversation versions and publish complete files.

use canonical
use record
use fsutil

## An attachment identified by the first record that referred to it.
export type Job = {id: Str, filename: Str, path: Str}
type Pointer = {id: Str, name: Str?}
type Ordered = {key: Str, job: Job}

pure step(hash: Int, unit: Int) -> Int {
  (hash.word_xor(unit) * 16777619).word_and(4294967295)
}

pure filename(id: Str, name: Str?) -> Result[Str, Error] {
  var hash = 2166136261
  for ch in id {
    let code = ch.ord() ?? 0
    if code > 65535 {
      hash = step(hash, 55296 + (code - 65536) / 1024)
      hash = step(hash, 56320 + (code - 65536) % 1024)
    } else { hash = step(hash, code) }
  }
  let clean = rx"[^A-Za-z0-9._-]+".replace((name ?? id).nfkd(), with: "_")
  let dots = rx"\.{2,}".replace(clean, with: "_")
  let compact = rx"_{2,}".replace(dots, with: "_")
  let stem = rx"^_+|_+$".replace(compact, with: "")[..80]
  let base = if stem in ["", ".", ".."] { "media" } else { stem }
  f"{base}-{bytes.pack_be(hash, 4)?.hex()}.bin"
}

pure identifier(text: Str) -> Str {
  if text.starts_with("file-service://") { text[15..].trim() } else { text.trim() }
}

pure visit(value: Any, key: Str?) -> List[Pointer] {
  var found: List[Pointer] = []
  if let Ok(text) = value.require(Str) {
    if key == "library_file_id" or text.starts_with("file-service://") {
      let id = identifier(text)
      if id != "" { found += [Pointer(id:, name: null)] }
    }
  } else if let Ok(items) = value.require(List[Any]) {
    for item in items { found += visit(item, null) }
  } else if let Ok(fields) = value.require(Map[Any]) {
    if key == "asset_pointer" {
      var name: Str? = null
      for field in ["file_name", "filename"] {
        let text = json.get(fields, [field], null).require(Str) ?? ""
        if text.trim() != "" { name = text; break }
      }
      for field in ["file_id", "id", "asset_pointer", "fileId"] {
        let id = identifier(json.get(fields, [field], null).require(Str) ?? "")
        if id != "" { found += [Pointer(id:, name:)]; break }
      }
    }
    for field in fields.keys() { found += visit(fields[field], field) }
  }
  found
}

## Media jobs from only the latest version of one conversation.
export proc jobs_for(path: Path, id: Str) -> Result[List[Job], Error] {
  if !path.exists()? { return [] }
  var latest: record.Saved? = null
  for raw in path.bytes_lines()? {
    let saved = record.decode(raw.decode_lossy())
    if saved != null and saved.id == id { latest = saved }
  }
  guard let saved = latest else { return [] }
  var pointers: Map[Pointer] = {}
  for pointer in visit(saved.record, null) {
    if pointer.id not in pointers or pointers[pointer.id].name == null { pointers[pointer.id] = pointer }
  }
  var ordered: List[Ordered] = []
  for pointer_id in pointers.keys() {
    let job = Job(id: pointer_id, filename: filename(pointer_id, pointers[pointer_id].name)?, path: "/backend-api/files/" + fsutil.encode_uri_component(pointer_id) + "/download")
    ordered += [Ordered(key: canonical.utf16_order(pointer_id), job:)]
  }
  [item.job for item in ordered |> sort-by .key]
}

## Keep the first filename across versions and prefer named pointers within one record.
export proc jobs(path: Path) -> Result[List[Job], Error] {
  var all: Map[Bool] = {}
  var ordered: List[Ordered] = []
  return [] if !path.exists()?
  for raw in path.bytes_lines()? {
    let saved = record.decode(raw.decode_lossy())
    continue when saved == null
    var pointers: Map[Pointer] = {}
    for pointer in visit(saved.record, null) {
      let id = pointer.id
      continue when id in all
      if id not in pointers or pointers[id].name == null { pointers[id] = pointer }
    }
    for id in pointers.keys() {
      all[id] = true
      let job = Job(id:, filename: filename(id, pointers[id].name)?, path: "/backend-api/files/" + fsutil.encode_uri_component(id) + "/download")
      let key = canonical.utf16_order(id)
      ordered += [Ordered(key:, job:)]
    }
  }
  [item.job for item in ordered |> sort-by .key]
}

## The host truncates this preview in UTF-16 code units.
export error Attachment = Response

## Result of a single local publication.
export enum Outcome: Str { Saved = "saved", Existing = "existing", Oversized = "oversized" }

## Attachment targets must be single filenames produced by the archive planner.
export pure valid_name(name: Str) -> Bool { rx"^[A-Za-z0-9._-]+-[0-9a-f]{8}\.bin$".matches(name) }

## Oversized responses carry only enough bytes to identify a server error.
export pure body_size(size: Int, limit: Int) -> Int {
  if limit > 0 and size > limit and size > 2048 { 2048 } else { size }
}

## Treat zero as unlimited and never overwrite an existing attachment.
export proc publish(dir: Path, name: Str, data: Bytes, limit: Int, length: Int? = null) -> Result[Outcome, Error] {
  guard valid_name(name) else { fail "Invalid attachment name" }
  let target = dir / name
  if target.exists(follow_symlinks: false)? { return Existing }
  let size = length ?? data.len()
  let oversized = limit > 0 and size > limit
  let expected = body_size(size, limit)
  if data.len() != size and data.len() != expected { fail "Incomplete attachment body" }
  if data.len() == 0 { fail "empty media response" }
  let raw = data[..2048].decode_lossy()
  let text = if raw.starts_with("\u{feff}") { raw[1..] } else { raw }
  let preview = record.decode_json(text) ?? null
  if json.get(preview, ["status"], null) == "error" {
    for field in ["error_code", "error_type"] {
      if json.get(preview, [field], null).require(Str) is Ok(_) { return Err(Attachment.Response(text[..200])) }
    }
  }
  if limit < 0 { fail "Invalid media size" }
  if oversized { return Oversized }
  dir.mkdir(parents: true)?
  let staged = fs.temp_sibling(target)?
  staged.mkdir(parents: false)?
  let file = staged / "attachment"
  defer { let _ = file.unlink(); let _ = staged.remove_dir() }
  file.write(data, mode: 0o600.clear_bits(fs.umask()?))?
  let linked = file.hardlink(at: target)
  if linked is Err(_) and target.exists(follow_symlinks: false)? { return Existing }
  linked?
  Saved
}
