##! Append record versions without truncating prior archive data.

## Append a record line, separating it from any torn final line.
export proc append(file: Path, line: Str) -> Result[Unit, Error] {
  let lock = fs.lock(file, mode: 0o600)?
  let opened = fs.open_file(file)?
  let size = opened.size()?
  var separator = ""
  if size > 0 {
    let previous = opened.read_at(f"{size - 1}".parse_uint()?, 1)?
    if previous != bytes.from_text("\n") { separator = "\n" }
  }
  opened.close()
  let fd = unix.open_fd(file, write: true, flags: ["append", "nofollow"])?
  defer { unix.close_fd(fd) }
  let data = bytes.from_text(separator + line + "\n")
  var sent = 0
  while sent < data.len() {
    let written = unix.write_fd(fd, data.slice(sent))?
    fail "Could not append the archive record." if written == 0
    sent += written
  }
  fs.unlock(lock)
}
