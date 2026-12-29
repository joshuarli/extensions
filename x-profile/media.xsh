##! Save the pictures and videos of archived posts.

use control
use output
use store
use transfer

const JOBS = 4
const BATCH = 8

## How a run's downloads ended.
export type Tally = {total: Int, saved: Int, failed: Int, skipped: Int, stopped: Bool}

pure absent(task: transfer.Task) -> transfer.Got { transfer.Got(name: task.name, status: "failed", bytes: null, sha256: null, error: "Not on disk, and --export-only downloads nothing.") }

pure safe(name: Str) -> Bool { name not in ["", ".", ".."] and "/" not in name and "\\" not in name and "\0" not in name }

proc read_index(file: Path) -> Result[Map[Str], Error] {
  return {} if !file.exists()
  guard let known = json.get(json.read(file) ?? null, ["bySha256"], null).require(Map[Str]) else { return {} }
  var out = {key: value for {key, value} in known if rx"^[0-9a-f]{64}$".matches(key) and safe(value)}
  out
}

# The other file may have changed since it was indexed, so its bytes are read again.
proc link(folder: Path, got: transfer.Got, filename: Str, other: Str) -> Result[Bool, Error] {
  let peer = folder / other
  return false if other == filename or !peer.exists() or ! peer.is_file()
  return false if hash.digest_file(peer, "sha256")?.hex() != got.sha256
  let staged = fs.temp_sibling(folder / filename)?
  return false if fs.link(peer, staged) is Err(_)
  staged.rename(to: folder / filename, overwrite: true)
  true
}

proc record(archive: store.Store, got: transfer.Got) {
  let _ = archive.db.execute(
    "UPDATE jobs SET status = ?, bytes = NULLIF(?, -1), sha256 = NULLIF(?, ''), error = NULLIF(?, '') WHERE name = ?",
    [got.status, got.bytes ?? -1, got.sha256 ?? "", got.error ?? "", got.name],
  )?
  Ok(())
}

## Save every file that is not on disk yet, or only record it as failed when offline. limit is in bytes; 0 means none.
export proc save_all(run_: control.Run, archive: store.Store, limit: Int, offline: Bool) -> Result[Tally, Error] {
  let folder = archive.dir / "media"
  folder.mkdir()
  for entry in fs.children(folder)? {
    if entry.name.starts_with(".") and entry.name.ends_with(".tmp") { entry.path.remove() }
  }
  let have = {[entry.name]: true for entry in fs.children(folder)?}
  let listed = output.jobs(archive)?
  let wanted = [job for job in listed if job.filename not in have]
  var tally = Tally(total: listed.len(), saved: listed.len() - wanted.len(), failed: 0, skipped: 0, stopped: false)
  let index_file = archive.dir / "media-index.json"
  var known = read_index(index_file)?
  var next = 0
  while next < wanted.len() {
    if control.check(run_) is Err(_) {
      tally.stopped = true
      break
    }
    let end = if next + BATCH < wanted.len() { next + BATCH } else { wanted.len() }
    let tasks = [transfer.Task(name: job.name, filename: job.filename, url: job.url, folder:, limit:, source: transfer.Profile) for job in wanted[next..end]]
    let results = if offline { [absent(task) for task in tasks] } else { tasks |> par-map(jobs: JOBS) { |task| transfer.save(task)? } |> collect() }
    for offset, got in results {
      let filename = wanted[next + offset].filename
      record(archive, got)
      if got.status == "failed" { tally.failed += 1 } else if got.status == "skipped" { tally.skipped += 1 } else {
        tally.saved += 1
        let digest = got.sha256 ?? ""
        let other = known.get(digest) ?? ""
        if other == "" or !link(folder, got, filename, other) { known[digest] = filename }
      }
    }
    next = end
    var text = f"{tally.saved} saved"
    if tally.failed > 0 { text = f"{text} · {tally.failed} failed" }
    if tally.skipped > 0 { text = f"{text} · {tally.skipped} skipped" }
    control.progress(run_, "media", next, wanted.len(), text)
  }
  index_file.write_atomic(json.encode({bySha256: known})? + "\n")
  tally
}
