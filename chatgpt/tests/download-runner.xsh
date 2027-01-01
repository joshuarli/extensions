proc conversation_body(id: Str, title: Str, parts: List[Any], attachments: List[Any] = []) -> Str {
  let mapping: Map[Any] = {
    "client-created-root": {id: "client-created-root", parent: null, children: ["u1"], message: null},
    u1: {id: "u1", parent: "client-created-root", children: [], message: {id: "u1", author: {role: "user"}, create_time: 1.0, content: {content_type: "text", parts: parts}, metadata: {attachments: attachments}}},
  }
  json.encode({title: title, create_time: "2026-01-01T00:00:00Z", update_time: "2026-01-02T00:00:00Z", conversation_id: id, mapping: mapping})?
}

test downloads_one_conversation_and_its_media { |ctx|
  let dir = test.temp_dir(ctx)?
  let home = path.absolute(ctx.file)?.parent().parent()
  let runner = home.parent() / "xsh/run"
  let driver = dir / "driver"
  driver.write(f"#!/bin/sh\nexec '{runner}' '{home}/fixtures/driver.xsh' \"$@\"\n", mode: 0o755)
  (dir / "session.json").write("{\"accessToken\":\"tok\",\"user\":{\"id\":\"acct-1\"}}")
  (dir / "conversations.json").write("{\"items\":[{\"id\":\"c1\",\"title\":\"First\",\"create_time\":\"2026-01-01T00:00:00Z\",\"update_time\":\"2026-01-02T00:00:00Z\",\"is_archived\":false}],\"total\":1}")
  (dir / "records").mkdir()?
  (dir / "records/c1.json").write(conversation_body("c1", "First", ["Hello"], [{id: "file-1", library_file_id: "lib-1", name: "notes.md"}]))?
  (dir / "media").mkdir()?
  (dir / "media/file-1.bin").write("media-bytes")
  let binary = e"DL_XSH"?
  let out = dir / "out"
  let env = {CHATGPT_ARCHIVE_SHADOWDRIVER: driver.display(), CHATGPT_ARCHIVE_CDP_URL: dir.display()}
  let child = process.capture(process.command_argv(binary, [binary, "main.xsh", "download", "--out", out.display()], env:))?
  assert child.status.ok, child.stderr.decode_lossy()
  let stdout = child.stdout.decode_lossy()
  assert "Archived 1 conversation(s)" in stdout, stdout
  let account = out / "chatgpt-acct-1"
  assert !(account / "records.jsonl").exists()?
  let markdown = (account / "c1.md").read_text()?
  assert markdown == "# First\n\n## User\n\nHello\n\nAttached: notes.md — media/notes.md-bba43081.bin\n", markdown
  let manifest = json.read(account / "manifest.json")?
  assert json.get(manifest, ["version"])? == 2
  assert json.get(manifest, ["total"])? == 1
  let chats = json.get(manifest, ["chats"], null).require(List[Any])?
  assert json.get(chats[0], ["id"])? == "c1"
  assert json.get(chats[0], ["file"])? == "c1.md"
  assert (account / "state.json").exists()?
  var media_files: List[Path] = []
  for entry in fs.children(account / "media")? { media_files += [entry.path] }
  assert media_files.len() == 1
  assert media_files[0].read_bytes()? == b"media-bytes"
  assert "\"downloaded\": 1" in (account / "manifest.json").read_text()?
}

test direct_chat_url_downloads_only_that_conversation { |ctx|
  let dir = test.temp_dir(ctx)?
  let home = path.absolute(ctx.file)?.parent().parent()
  let runner = home.parent() / "xsh/run"
  let driver = dir / "driver"
  driver.write(f"#!/bin/sh\nexec '{runner}' '{home}/fixtures/driver.xsh' \"$@\"\n", mode: 0o755)
  (dir / "session.json").write("{\"accessToken\":\"tok\",\"user\":{\"id\":\"acct-1\"}}")
  (dir / "records").mkdir()?
  (dir / "records/c1.json").write(conversation_body("c1", "First", ["Hello"], [{id: "file-1", library_file_id: "lib-1", name: "notes.md"}]))?
  (dir / "records/c2.json").write(conversation_body("c2", "Other", ["Other"]))?
  (dir / "media").mkdir()?
  (dir / "media/file-1.bin").write("media-bytes")
  let binary = e"DL_XSH"?
  let out = dir / "out"
  let env = {CHATGPT_ARCHIVE_SHADOWDRIVER: driver.display(), CHATGPT_ARCHIVE_CDP_URL: dir.display()}
  let child = process.capture(process.command_argv(binary, [binary, "main.xsh", "https://chatgpt.com/c/c1", "--out", out.display()], env:))?
  assert child.status.ok, child.stderr.decode_lossy()
  let stdout = child.stdout.decode_lossy()
  assert "Archived 1 conversation(s)" in stdout, stdout
  let account = out / "chatgpt-acct-1"
  assert (account / "c1.md").exists()?
  assert !(account / "c2.md").exists()?
  assert !(account / "records.jsonl").exists()?
  var media_files: List[Path] = []
  for entry in fs.children(account / "media")? { media_files += [entry.path] }
  assert media_files.len() == 1
  assert media_files[0].read_bytes()? == b"media-bytes"
  let state = (account / "state.json").read_text()?
  assert "\"complete\": false" in state, state
  assert "\"scanned\": 0" in state, state
  let second = process.capture(process.command_argv(binary, [binary, "main.xsh", "download", "https://chatgpt.com/c/c1", "--out", out.display()], env:))?
  assert second.status.ok, second.stderr.decode_lossy()
  assert "skipped 1 already saved" in second.stdout.decode_lossy(), second.stdout.decode_lossy()
  assert (account / "c1.md").read_text()? == "# First\n\n## User\n\nHello\n\nAttached: notes.md — media/notes.md-bba43081.bin\n"
}
