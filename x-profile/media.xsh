use assets

enum Outcome: Str { Saved = "saved", Skipped = "oversize", Failed = "failed", Pending = "pending" }

proc save(file: assets.Asset, dest: Path, skipped: Path) -> Result[Unit] {
  let response = net.open({method: "GET", url: file.url, redirects: 0, fail_status: true, timeout: 90s})?
  fail "unexpected HTTP status" unless response.status == 200
  for header in response.headers {
    continue unless header.name.lower() == "content-length"
    guard let length = header.value.parse_int() else { fail "invalid Content-Length" }
    fail "negative Content-Length" if length < 0
    if assets.oversized(length) {
      skipped.write_atomic(header.value)
      return Ok(())
    }
  }
  var chunks: List[Bytes] = []
  var size = 0
  while true {
    guard let chunk = response.read(65536)? else { break }
    size += chunk.len()
    if assets.oversized(size) {
      skipped.write_atomic("over 16 MiB")
      return Ok(())
    }
    chunks += [chunk]
  }
  let data = bytes.concat(chunks)
  fail "invalid media" unless assets.valid(data, file.suffix)
  dest.write_atomic(data)
  Ok(())
}

cli main(dir: Path, limit: Int) {
  exit 2 if limit < 0
  let media = dir / "media"
  media.mkdir()
  let lock = fs.lock(media, nonblocking: true)?
  let oversize = dir / "oversize"
  oversize.mkdir()
  var seen: Map[Outcome] = {}
  var manifest: List[Str] = []
  var attempted = 0
  var missing = 0
  var skipped = 0
  for line in (dir / "posts.ndjson").lines()? {
    let post = assets.decode(json.decode(line)?)?
    let id = post.id
    for file in post.files {
      let name = assets.filename(file)
      let dest = media / name
      let marker = oversize / name
      if name not in seen {
        if dest.exists()? {
          let meta = dest.metadata()?
          if meta.kind != "file" or assets.oversized(meta.size) or !assets.valid(dest.read_prefix(12)?, file.suffix) {
            eprint f"{name}: invalid cached media or file exceeds 16 MB"
            exit 1
          }
          seen[name] = .Saved
        } else if marker.exists()? {
          seen[name] = .Skipped
        } else if attempted < limit {
          attempted += 1
          match save(file, dest, marker) {
            Err(e) => {
              eprint f"{name} {e.message}"
              seen[name] = .Failed
            }
            Ok(_) => seen[name] = if marker.exists()? { .Skipped } else { .Saved }
          }
        } else {
          seen[name] = .Pending
        }
        if seen[name] == .Skipped { skipped += 1 } else if seen[name] != .Saved { missing += 1 }
      }
      manifest += [json.encode({id, name, url: file.url, outcome: seen[name]})? + "\n"]
    }
  }
  (dir / "assets.ndjson").write_atomic(manifest.join(""))
  eprint f"{seen.len()} assets, {attempted} attempted, {skipped} over 16 MB, {missing} missing"
  exit 1 if missing > 0
}
