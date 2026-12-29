##! Stream framed archive values into the publish.xsh staging writer.

proc frame_text(value: Any, indent: Str) -> Result[Str, Error] {
  let json = json.encode(value, pretty: true)?.replace("\n", with: "\n" + indent)
  let bytes = bytes.from_text(json)
  f"{bytes.len()}\n{json}"
}

proc rows_text(values: List[Any]) -> Result[Str, Error] {
  var out = f"{values.len()}\n"
  for value in values {
    out += frame_text(value, "    ")?
  }
  out
}

proc run_publish(root: Path, dir: Path, kind: Str, phase: Str, frames: Str) -> Result[Unit, Error] {
  let runner = root / "xsh/run"
  let script = root / "x-archive/publish.xsh"
  let call = process.command_argv(runner, [runner.display(), script.display(), dir.display(), kind, phase], stdin: bytes.from_text(frames + "commit\n"))
  let got = process.capture(call)?
  if !got.status.ok { fail f"Could not publish {kind}.json." }
  Ok(())
}

## Publish one social list file atomically.
export proc social(root: Path, dir: Path, kind: Str, account_id: Str, captured_at: Str, users: List[Any]) -> Result[Unit, Error] {
  var frames = frame_text(account_id, "")?
  frames += frame_text(captured_at, "")?
  frames += rows_text(users)?
  run_publish(root, dir, kind, "initial", frames)
}

## Publish one collection export, with its media manifest when final.
export proc collection(root: Path, dir: Path, kind: Str, metadata: Any, folders: List[Any], posts: List[Any], manifest: List[Any]?) -> Result[Unit, Error] {
  var frames = frame_text(metadata, "  ")?
  if kind == "bookmarks" { frames += rows_text(folders)? }
  frames += rows_text(posts)?
  if let entries = manifest { frames += rows_text(entries)? }
  run_publish(root, dir, kind, if manifest == null { "initial" } else { "final" }, frames)
}
