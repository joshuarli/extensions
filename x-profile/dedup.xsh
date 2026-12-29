##! Verify local media before reusing bytes from a previous download.

## Index entries must name a single file in the media directory.
export pure safe(name: Str) -> Bool {
  name not in ["", ".", ".."] and "/" not in name and "\\" not in name and "\0" not in name
}

## Keep valid entries even when other rows in the index are corrupt.
export proc read_index(file: Path) -> Result[Map[Str], Error] {
  guard let known = json.get(json.read(file) ?? null, ["bySha256"], null).require(Map[Any]) else { return {} }
  var clean: Map[Str] = {}
  for {key, value} in known {
    continue when !rx"^[0-9a-f]{64}$".matches(key)
    guard let name = value.require(Str) else { continue }
    if safe(name) { clean[key] = name }
  }
  clean
}

## Hash the actual link that will replace the fresh download, without following symlinks.
export proc link(folder: Path, digest: Str, filename: Str, other: Str) -> Result[Bool, Error] {
  return false if other == filename or !safe(other)
  let peer = folder / other
  guard let info = fs.stat(peer) else { return false }
  return false if info.kind != "file"
  let target = folder / filename
  let staged = fs.temp_sibling(target)?
  if fs.link(peer, staged) is Err(_) { return false }
  defer { let _ = staged.unlink() }
  let linked = fs.stat(staged)?
  return false if linked.kind != "file" or linked.dev != info.dev or linked.ino != info.ino
  return false if hash.digest_file(staged, "sha256")?.hex() != digest
  staged.rename(to: target, overwrite: true)?
  true
}
