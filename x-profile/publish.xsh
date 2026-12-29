##! Serialize completed collection transfers and update their shared digest index.

use dedup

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

if args.len() != 1 { eprint "Usage: publish.xsh STAGING"; exit 2 }
let staging = fp"{args[0]}"
let folder = staging.parent().parent()
var index = dedup.read_index(folder / "media-index.json")?
while true {
  let line = io.stdin_line()?
  if line == "" { break }
  let file = json.decode(line)?.require(File)?
  let linked = publish(staging, file, index.get(file.sha256) ?? "")
  var problem: Str? = null
  match linked {
    Err(e) => problem = e.message
    Ok(reused) => {
      if !reused {
        index[file.sha256] = file.filename
        if let Err(e) = save(folder, index) { problem = e.message }
      }
    }
  }
  print (json.encode({slot: file.slot, error: problem})?)
  io.flush_stdout()
}
