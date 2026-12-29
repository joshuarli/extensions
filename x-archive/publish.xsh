##! Publish one complete collection without holding the serialized archive in memory.

use migration

# Each frame contains a pretty-printed JSON value. Keep the host's object order,
# escaping and number formatting, including arbitrary nested raw tweet fields.
proc frame(file: FsFile) -> Result[Unit, Error] {
  var remaining = io.stdin_line()?.parse_int()?
  if remaining <= 0 { fail "Invalid archive value size." }
  var offset = file.size()?
  while remaining > 0 {
    let chunk = io.stdin_read(if remaining > 65536 { 65536 } else { remaining })?
    if chunk.len() == 0 { fail "Incomplete archive value." }
    file.write_at(offset, chunk)?
    offset += chunk.len()
    remaining -= chunk.len()
  }
  Ok(())
}

proc array(file: FsFile, key: Str) -> Result[Unit, Error] {
  let count = io.stdin_line()?.parse_int()?
  if count < 0 { fail "Invalid archive row count." }
  file.write_at(file.size()?, f",\n  \"{key}\": [")?
  for i in range(count) {
    file.write_at(file.size()?, if i == 0 { "\n    " } else { ",\n    " })?
    frame(file)?
  }
  file.write_at(file.size()?, if count == 0 { "]" } else { "\n  ]" })
}

proc publish(dir: Path, kind: migration.Kind, manifest: Bool) -> Result[Unit, Error] {
  let name = if kind == migration.Bookmarks { "bookmarks" } else { "likes" }
  let stage = fs.tempdir_in(dir)?
  let path = stage.host_path()? / "archive.json"
  path.write("", mode: 0o644.clear_bits(fs.umask()?))?
  with file = fs.open_file(path)? {
    file.write_at(0, "{\n  \"export_metadata\": ")?
    frame(file)?
    if kind == migration.Bookmarks { array(file, "folders")? }
    array(file, name)?
    if manifest { array(file, "media_manifest")? }
    if io.stdin_line()? != "commit" or io.stdin_read(1)?.len() != 0 { fail "Incomplete archive stream." }
    file.write_at(file.size()?, "\n}\n")?
    file.sync()?
  }
  path.rename(to: dir / f"{name}.json", overwrite: true)?
  # Some filesystems do not support directory fsync.
  let _ = fs.fsync(dir)
  Ok(())
}

if args.len() != 3 or args[2] not in ["initial", "final"] {
  eprint "Usage: publish.xsh DIRECTORY bookmarks|likes initial|final"
  exit 2
}
if let Err(e) = publish(fp"{args[0]}", args[1].require(migration.Kind)?, args[2] == "final") {
  eprint (e.message)
  exit 1
}
