##! Save the pictures and videos of archived posts.

use control
use output
use store

const HEADERS = [
  {name: "User-Agent", value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36"},
  {name: "Referer", value: "https://x.com/"},
]
const ATTEMPTS = 3
const SMALLEST = 512
const JOBS = 4
const BATCH = 8

## How a run's downloads ended.
export type Tally = {total: Int, saved: Int, failed: Int, skipped: Int, stopped: Bool}
type Header = {name: Str, value: Str}
type Task = {job: output.Job, folder: Path, limit: Int}
type Got = {name: Str, status: Str, bytes: Int?, sha256: Str?, error: Str?}

# X serves PNG, WebP and GIF pictures under their own format only.
pure address(url: Str) -> Str {
  let found = rx"^(https://pbs\.twimg\.com/media/[^?]+)\.(png|webp|gif)\?format=jpg(&name=orig)?$".captures(url)
  if found.len() > 2 { f"{found[1]}.{found[2]}?format={found[2]}&name=orig" } else { url }
}

pure header(headers: List[Header], name: Str) -> Str? {
  for entry in headers { return entry.value if entry.name.lower() == name }
  null
}

proc fetch(task: Task, staged: Path) -> Result[Got, Error] {
  let name = task.job.name
  let response = net.open({method: "GET", url: address(task.job.url), headers: HEADERS, timeout: 120s})?
  fail f"HTTP {response.status}" if response.status != 200
  let kind = (header(response.headers, "content-type") ?? "").split(";")[0].trim().lower()
  fail f"error page served as {kind}" if kind.starts_with("text/") or kind in ["application/json", "application/xml"]
  let declared = (header(response.headers, "content-length") ?? "").parse_int() ?? 0
  return Got(name:, status: "skipped", bytes: declared, sha256: null, error: null) if task.limit > 0 and declared > task.limit
  let file = fs.open_file(staged, create: true, exclusive: true)?
  var size = 0
  while true {
    let chunk = response.read(65536)?
    break when chunk == null
    return Got(name:, status: "skipped", bytes: size, sha256: null, error: null) if task.limit > 0 and size + chunk.len() > task.limit
    file.write_at(size, chunk)
    size += chunk.len()
  }
  fail f"the body ended after {size} of {declared} bytes" if declared > 0 and size != declared
  fail f"suspiciously small body ({size} bytes)" if size < SMALLEST
  file.sync(.Barrier)
  let sha256 = hash.digest_file(staged, "sha256")?.hex()
  staged.rename(to: task.folder / task.job.filename, overwrite: true)
  Got(name:, status: "downloaded", bytes: size, sha256:, error: null)
}

proc save(task: Task) -> Result[Got, Error] {
  var problem = ""
  for _ in range(ATTEMPTS) {
    let staged = fs.temp_sibling(task.folder / task.job.filename)?
    let got = fetch(task, staged)
    if staged.exists() { staged.remove() }
    match got {
      Ok(found) => return found
      Err(e) => problem = e.message
    }
  }
  Got(name: task.job.name, status: "failed", bytes: null, sha256: null, error: if problem.count_chars() > 160 { problem[..160] } else { problem })
}

pure absent(job: output.Job) -> Got { Got(name: job.name, status: "failed", bytes: null, sha256: null, error: "Not on disk, and --export-only downloads nothing.") }

pure safe(name: Str) -> Bool { name not in ["", ".", ".."] and "/" not in name and "\\" not in name and "\0" not in name }

proc read_index(file: Path) -> Result[Map[Str], Error] {
  return {} if !file.exists()
  guard let known = json.get(json.read(file) ?? null, ["bySha256"], null).require(Map[Str]) else { return {} }
  var out = {key: value for {key, value} in known if rx"^[0-9a-f]{64}$".matches(key) and safe(value)}
  out
}

# The other file may have changed since it was indexed, so its bytes are read again.
proc link(folder: Path, got: Got, filename: Str, other: Str) -> Result[Bool, Error] {
  let peer = folder / other
  return false if other == filename or !peer.exists() or ! peer.is_file()
  return false if hash.digest_file(peer, "sha256")?.hex() != got.sha256
  let staged = fs.temp_sibling(folder / filename)?
  return false if fs.link(peer, staged) is Err(_)
  staged.rename(to: folder / filename, overwrite: true)
  true
}

proc record(archive: store.Store, got: Got) {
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
    let tasks = [Task(job:, folder:, limit:) for job in wanted[next..end]]
    let results = if offline { [absent(task.job) for task in tasks] } else { tasks |> par-map(jobs: JOBS) { |task| save(task)? } |> collect() }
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
