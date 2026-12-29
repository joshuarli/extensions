##! Append record versions without truncating prior archive data.

## The next append needs a separator if the previous write ended mid-line.
export proc needs_separator(file: Path) -> Result[Bool, Error] {
  if !file.exists()? { return false }
  with opened = fs.open_file(file)? {
    let size = opened.size()?
    if size == 0 { return false }
    opened.read_at(f"{size - 1}".parse_uint()?, 1)? != b"\n"
  }
}

## Append a record line, separating it from any torn final line.
export proc append(file: Path, line: Str) -> Result[Unit, Error] {
  let lock = fs.lock(file, mode: 0o600)?
  let separator = if needs_separator(file)? { "\n" } else { "" }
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
