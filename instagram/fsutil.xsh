##! Filesystem helpers with the reference archiver's publication and error rules.

## Whether a host path error means the entry is missing.
export pure not_found(error: Error) -> Bool {
  error.message.find("No such file or directory") != null or error.message.find("NotFound") != null
}

## Immediate child names of a directory, including hidden entries.
export proc list_names(path: Path) -> Result[List[Str], Error] {
  match try { fs.children(path)? |> collect() } {
    Ok(entries) => [entry.name for entry in entries]
    Err(e) => {
      if not_found(e) { return [] }
      Err(e)
    }
  }
}

## Read UTF-8 text, returning null only when the path is missing.
export proc read_text_or_null(path: Path) -> Result[Str?, Error] {
  match fs.stat(path) {
    Err(e) => {
      if not_found(e) { return null }
      return Err(e)
    }
    Ok(_) => path.read_text()?
  }
}

## Byte size of a path, or null when the path is missing.
export proc size_or_null(path: Path) -> Result[Int?, Error] {
  match fs.stat(path) {
    Err(e) => {
      if not_found(e) { return null }
      return Err(e)
    }
    Ok(meta) => meta.size
  }
}

## Immediate directory names, without following symlinks.
export proc list_dirs(path: Path) -> Result[List[Str], Error] {
  var out: List[Str] = []
  match try { fs.children(path)? |> collect() } {
    Ok(entries) => {
      for entry in entries {
        if entry.kind == "dir" { out += [entry.name] }
      }
      out
    }
    Err(e) => {
      if not_found(e) { return [] }
      Err(e)
    }
  }
}

## Immediate regular-file names, without following symlinks.
export proc list_files(path: Path) -> Result[List[Str], Error] {
  var out: List[Str] = []
  match try { fs.children(path)? |> collect() } {
    Ok(entries) => {
      for entry in entries {
        if entry.kind == "file" { out += [entry.name] }
      }
      out
    }
    Err(e) => {
      if not_found(e) { return [] }
      Err(e)
    }
  }
}

## Remove one directory entry, ignoring a missing path.
export proc remove_if_exists(path: Path) -> Result[Unit, Error] {
  match try { path.unlink() } {
    Ok(_) => ()
    Err(e) => {
      if not_found(e) { () } else { Err(e)? }
    }
  }
  Ok(())
}

## Whether the path exists, following symlinks.
export proc exists(path: Path) -> Result[Bool, Error] {
  match fs.stat(path) {
    Ok(_) => true
    Err(e) => {
      if not_found(e) { return false }
      Err(e)
    }
  }
}

## Write text atomically with mode 0600 by default, replacing the destination by rename.
export proc write_atomic_text(path: Path, text: Str, mode: Int = 0o600) -> Result[Unit, Error] {
  write_atomic_data(path, bytes.from_text(text), mode)
}

## Write bytes atomically with mode 0600 by default, replacing the destination by rename.
export proc write_atomic_bytes(path: Path, data: Bytes, mode: Int = 0o600) -> Result[Unit, Error] {
  write_atomic_data(path, data, mode)
}

proc write_atomic_data(path: Path, data: Bytes, mode: Int) -> Result[Unit, Error] {
  path.parent().mkdir()?
  let staged = fs.temp_sibling(path)?
  var published = false
  defer { if !published { let _ = remove_if_exists(staged) } }
  staged.write(data, mode: mode)?
  fs.fsync(staged)?
  staged.rename(to: path, overwrite: true)?
  published = true
  let _ = fs.fsync(path.parent())
  Ok(())
}

## UTF-8 percent encoding as JavaScript encodes one URL component.
export pure encode_uri_component(value: Str) -> Str {
  let raw = bytes.from_text(value)
  let safe = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()"
  let hex = "0123456789ABCDEF"
  var out = ""
  for index in range(raw.len()) {
    let byte = raw.byte_at(index) ?? 0
    let letter = if byte < 128 { safe.find(bytes.from_ints([byte]).utf8() ?? "") != null } else { false }
    if letter {
      out += bytes.from_ints([byte]).utf8() ?? ""
    } else {
      out += "%" + hex[byte / 16..byte / 16 + 1] + hex[byte % 16..byte % 16 + 1]
    }
  }
  out
}

## Escape one string as JSON.stringify does.
export pure json_string(value: Str) -> Str {
  var out = "\""
  let hex = "0123456789abcdef"
  for ch in value {
    let code = ch.ord() ?? 0
    match code {
      34 => { out += "\\\"" }
      92 => { out += "\\\\" }
      8 => { out += "\\b" }
      12 => { out += "\\f" }
      10 => { out += "\\n" }
      13 => { out += "\\r" }
      9 => { out += "\\t" }
      else => {
        if code < 32 {
          out += "\\u00" + hex[code / 16..code / 16 + 1] + hex[code % 16..code % 16 + 1]
        } else { out += ch }
      }
    }
  }
  out + "\""
}

## Escape HTML as the reference renderer does.
export pure escape_html(value: Str) -> Str {
  value.replace("&", with: "&amp;").replace("<", with: "&lt;").replace(">", with: "&gt;").replace("\"", with: "&quot;").replace("'", with: "&#39;")
}
