test downloads_one_conversation_and_its_media { |ctx|
  let dir = test.temp_dir(ctx)?
  let home = path.absolute(ctx.file)?.parent().parent()
  let runner = home.parent() / "xsh/run"
  let driver = dir / "driver"
  driver.write(f"#!/bin/sh\nexec '{runner}' '{home}/fixtures/driver.xsh' \"$@\"\n", mode: 0o755)
  (dir / "session.json").write("{\"accessToken\":\"tok\",\"user\":{\"id\":\"acct-1\"}}")
  (dir / "conversations.json").write("{\"items\":[{\"id\":\"c1\",\"title\":\"First\",\"create_time\":\"2026-01-01T00:00:00Z\",\"update_time\":\"2026-01-02T00:00:00Z\",\"is_archived\":false}],\"total\":1}")
  (dir / "records").mkdir()?
  (dir / "records/c1.json").write("{\"title\":\"First\",\"mapping\":{},\"attachments\":[\"file-service://file-1\"]}")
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
  let records = (account / "records.jsonl").read_text()?
  assert "\"id\":\"c1\"" in records, records
  assert (account / "manifest.json").exists()?
  assert (account / "state.json").exists()?
  var media_files: List[Path] = []
  for entry in fs.children(account / "media")? { media_files += [entry.path] }
  assert media_files.len() == 1
  assert media_files[0].read_bytes()? == b"media-bytes"
  let manifest = (account / "manifest.json").read_text()?
  assert "\"downloaded\": 1" in manifest, manifest
}

test direct_chat_url_downloads_only_that_conversation { |ctx|
  let dir = test.temp_dir(ctx)?
  let home = path.absolute(ctx.file)?.parent().parent()
  let runner = home.parent() / "xsh/run"
  let driver = dir / "driver"
  driver.write(f"#!/bin/sh\nexec '{runner}' '{home}/fixtures/driver.xsh' \"$@\"\n", mode: 0o755)
  (dir / "session.json").write("{\"accessToken\":\"tok\",\"user\":{\"id\":\"acct-1\"}}")
  (dir / "records").mkdir()?
  (dir / "records/c1.json").write("{\"title\":\"First\",\"create_time\":\"2026-01-01T00:00:00Z\",\"update_time\":\"2026-01-02T00:00:00Z\",\"conversation_id\":\"c1\",\"mapping\":{},\"attachments\":[\"file-service://file-1\"]}")
  (dir / "records/c2.json").write("{\"title\":\"Other\",\"create_time\":\"2026-01-01T00:00:00Z\",\"update_time\":\"2026-01-02T00:00:00Z\",\"conversation_id\":\"c2\",\"mapping\":{}}")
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
  let records = (account / "records.jsonl").read_text()?
  assert "\"id\":\"c1\"" in records, records
  assert "\"id\":\"c2\"" not in records, records
  assert records.split("\n").len() == 2, records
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
  assert (account / "records.jsonl").read_text()?.split("\n").len() == 2
}
