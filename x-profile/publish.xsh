##! Assign pending collection transfers and publish each completed file before reusing its slot.

use dedup
use transfer

const WORKERS = 4

type File = {slot: Int, filename: Str, sha256: Str}

proc publish(staging: Path, file: File, peer: Str) -> Result[Bool, Error] {
  if !dedup.safe(file.filename) or file.slot < 0 or !rx"^[0-9a-f]{64}$".matches(file.sha256) {
    fail "Invalid media publication request."
  }
  let media = staging.parent()
  let source = staging / f"{file.slot}"
  if fs.stat(source)?.kind != "file" { fail "Invalid media stage." }
  source.chmod(0o644.clear_bits(fs.umask()?))?
  source.rename(to: media / file.filename, overwrite: true)?
  dedup.link(media, file.sha256, file.filename, peer) ?? false
}

proc save(folder: Path, index: Map[Str]) -> Result[Unit, Error] {
  let root = fs.open_root(folder)?
  let name: RelPath = p"media-index.json".require()?
  root.write_atomic(name, json.encode({bySha256: index})? + "\n", mode: 0o644.clear_bits(fs.umask()?))
}

type Download = {filename: Str, bytes: Int, sha256: Str}
type Failure = {filename: Str, error: Str, publication: Bool}
type Skip = {filename: Str, bytes: Int}

proc coordinate(staging: Path, resume: Bool) -> Result[Unit, Error] {
  let media = staging.parent()
  let folder = media.parent()
  let names = json.decode(io.stdin_line()?)?.require(List[Str])?
  var wanted: List[Int] = []
  for i, name in names {
    guard dedup.safe(name) else { fail "Invalid media filename" }
    if resume and fs.stat(media / name, follow_symlinks: true) is Ok(_) { continue }
    wanted += [i]
  }
  let total = wanted.len()
  var cursor = if total < WORKERS { total } else { WORKERS }
  var slots = wanted[..cursor]
  print (json.encode({slots, total})?)
  io.flush_stdout()
  var index: Map[Str] = {}
  var loaded = false
  var downloadedDetails: List[Download] = []
  var failed: List[Failure] = []
  var skipped: List[Skip] = []
  while true {
    let line = io.stdin_line()?
    if line == "" { break }
    let got = json.decode(line)?.require(transfer.Got)?
    let slot = got.name.parse_int()?
    guard slot >= 0 and slot < slots.len() and slots[slot] >= 0 else { fail "Invalid media worker slot." }
    let filename = names[slots[slot]]
    if got.status == "downloaded" {
      guard let sha256 = got.sha256 else { fail "Missing media digest." }
      guard let bytes = got.bytes else { fail "Missing media size." }
      if !loaded {
        index = dedup.read_index(folder / "media-index.json")?
        loaded = true
      }
      let file = File(slot:, filename:, sha256:)
      var problem: Str? = null
      match publish(staging, file, index.get(sha256) ?? "") {
        Err(e) => problem = e.message
        Ok(reused) => {
          if !reused {
            index[sha256] = filename
            if let Err(e) = save(folder, index) { problem = e.message }
          }
        }
      }
      if let message = problem { failed += [Failure(filename:, error: message, publication: true)] } else { downloadedDetails += [Download(filename:, bytes:, sha256:)] }
    } else if got.status == "skipped" {
      guard let bytes = got.bytes else { fail "Missing skipped size." }
      skipped += [Skip(filename:, bytes:)]
    } else if got.status == "failed" {
      guard let message = got.error else { fail "Missing media failure." }
      failed += [Failure(filename:, error: message, publication: false)]
    } else { fail "Unknown media transfer result." }
    let next = if cursor < total { wanted[cursor] } else { null }
    slots[slot] = next ?? -1
    cursor += 1
    let progress = {total, downloaded: downloadedDetails.len(), skipped: skipped.len(), failed: failed.len()}
    print (json.encode({slot, next, progress})?)
    io.flush_stdout()
  }
  print (json.encode({total, downloaded: downloadedDetails.len(), failed, skipped, downloadedDetails})?)
  Ok(())
}

if args.len() != 2 or args[1] not in ["resume", "all"] { eprint "Usage: publish.xsh STAGING resume|all"; exit 2 }
if let Err(e) = coordinate(fp"{args[0]}", args[1] == "resume") {
  eprint (e.message)
  exit 1
}
