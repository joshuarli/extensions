##! Publish immutable archive generations, resume interrupted copies and verify restores.

use interruption

let signals = interruption.open()?
defer interruption.finish(signals)
on SIGINT [fs, process, error] { interruption.stop(signals, "INT") }
on SIGTERM [fs, process, error] { interruption.stop(signals, "TERM") }

let ops = process.script_path()?.resolve()?.parent()
let runner = ops.parent().parent() / "xsh/run"
let base = e"DL_ROOT" ?? "/Volumes/Sync/letterboxd"
let live = fp"{base}/letterboxd/letterboxd.sqlite"
let backup = fp"{live}.backup"
let staging = fp"{base}/.work"
let remote = e"SNAPSHOT_ROOT" ?? "drive://archives/letterboxd/"
let drive = e"GDRIVE" ?? "gdrive"
let profile = e"GDRIVE_PROFILE" ?? "personal"

enum Payload: Str { Database = "letterboxd.sqlite", Compressed = "letterboxd.sqlite.zst" }
type Manifest = {generation: Str, payload: Payload, sha256: Str, archive_sha256: Str, films: Int, size: Int, published_at: Str}
type Receipt = {id: Str, sha256: Str}

proc digest(file: Path) -> Result[Str, Error] { hash.digest_file(file, "sha256")?.hex() }

proc validate(file: Path) -> Result[Int, Error] {
  let script = ops / "validate-sqlite.xsh"
  let count = run.text $runner $script $file
  count.trim().parse_int()
}

proc transfer(source: Str, dest: Str, receipt: Path) -> Result[Receipt, Error] {
  let call = process.command_argv(drive, [drive, "--profile", profile, "cp", "--json", "--", source, dest])
  let got = process.capture(call)?
  receipt.write_atomic(got.stdout)?
  let data = json.decode(got.stdout.decode_lossy()) ?? null
  if !got.status.ok {
    let code = got.status.exit_code() ?? 1
    let category = json.get(data, ["error", "category"], null).require(Str) ?? "unknown"
    eprint f"drive-snapshot: gdrive exited {code} ({category}) copying to {dest}"
    exit code
  }
  guard json.get(data, ["outcome"], null) == "verified" else { fail f"receipt was not verified: {dest}" }
  json.get(data, ["result"])?.require(Receipt)
}

proc manifest(dir: Path, generation: Str) -> Result[Manifest, Error] {
  let data = json.read(dir / "manifest.json")?.require(Manifest)?
  if data.generation != generation or !rx"^[0-9A-Za-z-]+$".matches(generation) { fail "invalid generation" }
  data
}

proc upload(dir: Path, data: Manifest) {
  let prefix = remote + data.generation
  let file = dir / f"{data.payload}"
  let target = f"{prefix}.{data.payload}"
  if digest(file)? != data.sha256 { fail "staged payload hash mismatch" }
  let got = transfer(file.display(), target, dir / "receipt.json")?
  if got.sha256 != data.sha256 { fail "receipt hash does not match the payload" }
  let metadata = dir / "manifest.json"
  let confirmed = transfer(metadata.display(), prefix + ".manifest.json", dir / "manifest-receipt.json")?
  if confirmed.sha256 != digest(metadata)? { fail "manifest receipt hash mismatch" }
  (dir / "published").write_new("")?
  print f"published generation={data.generation} id={got.id} remote={target} sha256={got.sha256} films={data.films}"
}

proc prepare() -> Result[Path, Error] {
  let reserve = (e"SNAPSHOT_RESERVE_BYTES" ?? "268435456").parse_int()?
  if reserve < 0 { fail "invalid reserve" }
  let required = (backup.metadata()?.size * 2) + reserve
  let disk = run.text df -kP $staging
  let row = rx"\S+".find(disk.lines()[1])
  if row.len() < 4 or row[3].text.parse_int()? * 1024 < required { fail "insufficient free space" }
  let generation = time.format_ms(time.now(), "%Y%m%dT%H%M%SZ", utc: true)?
  let dest = staging / f"snapshot-{generation}"
  let temp = fs.temp_sibling(dest)?
  tempdir dir at temp {
    let file = dir / "letterboxd.sqlite"
    backup.copy(to: file)?
    let films = validate(file)?
    let archive_sha256 = digest(file)?
    let payload: Payload = if (e"SNAPSHOT_ZSTD" ?? "") == "1" { Compressed } else { Database }
    let path = dir / f"{payload}"
    if payload == Compressed {
      run zstd -q -19 $file -o $path
      file.unlink()?
      run zstd -q -d $path -o $file
      if digest(file)? != archive_sha256 { fail "compressed snapshot does not match" }
      file.unlink()?
    }
    let data = Manifest(generation:, payload:, sha256: digest(path)?, archive_sha256:, films:, size: path.metadata()?.size, published_at: generation)
    (dir / "manifest.json").write_new(json.encode(data, pretty: true, field_order: ["archive_sha256", "films", "generation", "payload", "published_at", "sha256", "size"])? + "\n")?
    dir.rename(to: dest, overwrite: false)?
  }
  dest
}

proc publish() {
  if !backup.exists()? or !backup.is_file()? { fail f"no backup at {backup}; run the watchdog backup first" }
  let keep = (e"SNAPSHOT_KEEP" ?? "3").parse_int()?
  if keep < 1 { fail "SNAPSHOT_KEEP must be positive" }
  staging.mkdir(parents: true)?
  let lock = fs.lock(staging, nonblocking: true)?
  defer { fs.unlock(lock) }
  var published: List[Path] = []
  var last: Manifest? = null
  for dir in staging.glob("snapshot-*")? |> sort {
    continue when !dir.is_dir()? or !(dir / "manifest.json").exists()? or !(dir / "manifest.json").is_file()?
    let data = manifest(dir, dir.name()[9..])?
    let marker = dir / "published"
    if !marker.exists(follow_symlinks: false)? { upload(dir, data) }
    if !marker.is_file()? { fail "invalid publication marker" }
    last = data
    published += [dir]
  }
  let current = last
  if current != null and current.archive_sha256 == digest(backup)? {
    print f"current generation={current.generation}"
  } else {
    let dir = prepare()?
    upload(dir, manifest(dir, dir.name()[9..])?)
    published += [dir]
  }
  if published.len() <= keep { return }
  for i in range(published.len() - keep) {
    let dir = published[i]
    for name in ["letterboxd.sqlite", "letterboxd.sqlite.zst", "receipt.json", "manifest-receipt.json", "manifest.json", "published"] {
      let path = dir / name
      if path.exists(follow_symlinks: false)? and path.is_file()? { path.unlink()? }
    }
    dir.remove_dir()?
  }
}

proc check_dest(dest: Path) {
  let wal = fp"{dest}-wal"
  if path.absolute(dest)? == path.absolute(live)? { fail "refusing to replace the live archive" }
  if dest.exists(follow_symlinks: false)? {
    if !dest.is_file()? { fail "destination is not a regular file" }
    let file = fs.stat(dest)?
    if live.exists()? {
      let original = fs.stat(live)?
      if file.dev == original.dev and file.ino == original.ino { fail "refusing to replace the live archive" }
    }
  }
  if wal.exists()? and wal.metadata()?.size > 0 { fail f"unfinished changes to another database at {wal}" }
}

proc fetch(generation: Str, dest: Path?) {
  guard rx"^[0-9A-Za-z-]+$".matches(generation) else { fail "invalid generation name" }
  if dest != null { check_dest(dest) }
  let parent = if dest == null { staging } else { dest.parent() }
  parent.mkdir(parents: true)?
  let temp = fs.temp_sibling(parent / "drive-snapshot")?
  tempdir dir at temp {
    let prefix = remote + generation
    let receipt = dir / "receipt.json"
    let _ = transfer(prefix + ".manifest.json", (dir / "manifest.json").display(), receipt)?
    let data = manifest(dir, generation)?
    let payload = dir / f"{data.payload}"
    let _ = transfer(f"{prefix}.{data.payload}", payload.display(), receipt)?
    let file = dir / "letterboxd.sqlite"
    if digest(payload)? != data.sha256 or payload.metadata()?.size != data.size { fail "payload hash mismatch" }
    if data.payload == Compressed { run zstd -q -d $payload -o $file }
    let sha = digest(file)?
    if sha != data.archive_sha256 { fail "archive hash mismatch" }
    let films = validate(file)?
    if films != data.films { fail "film count mismatch" }
    if dest != null {
      check_dest(dest)
      file.rename(to: dest, overwrite: true)?
      print f"restored generation={generation} to {dest} (integrity ok, sha256={sha}, films={films})"
    } else {
      print f"verified generation={generation} (sha256={sha}, films={films})"
    }
  }
}

proc start(words: List[Str]) -> Result[Unit, Error] {
  guard remote.starts_with("drive://") and remote.ends_with("/") else { fail "SNAPSHOT_ROOT must be a drive:// folder ending in /" }
  if words == ["publish"] { publish() } else if words.len() == 2 and words[0] == "verify" { fetch(words[1], null) } else if words.len() == 3 and words[0] == "restore" { fetch(words[1], fp"{words[2]}") } else { eprint "usage: drive-snapshot.sh publish | restore <generation> <local-path> | verify <generation>"; exit 2 }
}
if let Err(e) = start(args) { eprint f"drive-snapshot: {e.message}"; exit 1 }
