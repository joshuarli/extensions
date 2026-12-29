use history

pure selected(account: history.History, active: history.Listing, archived: history.Listing, window: history.Window, limit: Int?) -> Result[List[history.Chat], Error] {
  let chats = active.chats + archived.chats
  let selection = history.select_chats(account.saved, chats, window, limit)?
  [chats[pick.index] for pick in selection.todo]
}

pure empty_media() -> history.Media {
  history.Media(downloaded: 0, failed: 0, skipped: 0, errors: [], oversized: [])
}

test resume_and_refresh { |ctx|
  let root = test.temp_dir(ctx)?
  let legacy = root / "chatgpt-2026-11-20"
  legacy.mkdir()?
  let old = json.encode({format: "chatgpt-archive-record", version: 1, id: "old", title: "first", createdMs: 0, updatedMs: 1, url: "u", recordSha256: "digest", record: {}})?
  (legacy / "records.jsonl").write(old + "\n" + old.replace("first", with: "last") + "\ntorn")?
  let dir = root / "chatgpt-acct"
  assert history.resume(root, "acct", "different") is Err(_)
  assert !dir.exists()?
  dir.mkdir()?
  let file = dir / "records.jsonl"
  file.write("torn")?
  let first = history.resume(root, "acct", "acct")?
  assert first.saved["old"].title == "last"
  assert first.undecodable == 1
  let a = history.Chat(id: "a", title: "alpha", createdMs: 10, updatedMs: 20)
  let b = history.Chat(id: "b", title: "bravo", createdMs: 20, updatedMs: 30)
  let active = history.Listing(chats: [a, b], pages: 2, enumerated: true)
  let archived = history.Listing(chats: [b], pages: 1, enumerated: true)
  let window = history.Window(field: history.Updated, since: 20, until: 30)
  assert selected(first, active, archived, window, 1)? == [a]
  assert selected(first, active, archived, history.Window(field: history.Created, since: 20, until: 20), null)? == [b]
  assert history.append(first, "other", a, {}) is Err(_)
  history.append(first, "acct", a, {id: "a", text: "hello"})
  let prior = file.read_text()?
  assert prior.lines().len() == 3
  let saved = history.finish(first, "acct", active, archived, window.field, null, null, "2026-11-23T00:00:00Z", empty_media(), false)?
  assert saved.by_id.len() == 2
  assert saved.by_id["a"].digest == "e9c1c4396aa7de98115aea9a0488d560fba50688b855f215e2f36c2bcf811d61"
  let second = history.resume(root, "acct", "acct")?
  assert !second.checkpoint.active.complete
  assert second.checkpoint.active.scanned == 2.0
  assert selected(second, active, archived, window, null)? == [b]
  history.append(second, "acct", b, {id: "b"})
  let _ = history.finish(second, "acct", active, archived, window.field, null, null, "2026-11-24T00:00:00Z", empty_media(), false)?
  let third = history.resume(root, "acct", "acct")?
  assert third.checkpoint.active.complete
  assert third.checkpoint.archived.complete
  assert third.checkpoint.active.scanned == 4.0
  let changed = history.Chat(id: "b", title: "renamed", createdMs: 20, updatedMs: 30)
  let later = history.Listing(chats: [a, changed], pages: 2, enumerated: true)
  assert selected(third, later, archived, window, null)? == [changed]
  history.append(third, "acct", changed, {id: "b", text: "new"})
  let final = history.finish(third, "acct", later, archived, window.field, null, null, "2026-11-25T00:00:00Z", empty_media(), true)?
  assert final.by_id["b"].title == "renamed"
  assert file.read_text()?.starts_with(prior)
  assert file.read_text()?.lines().len() == 5
  let manifest = json.read(dir / "manifest.json")?
  assert json.get(manifest, ["sha256OfRecords"])? == file.read_bytes()?.sha256().hex()
  assert json.get(manifest, ["total"])? == 3
  assert json.get(manifest, ["archived"])? == 1
  assert !history.resume(root, "acct", "acct")?.checkpoint.active.complete
  let original = file.read_text()?
  let checkpoint = dir / "state.json"
  checkpoint.write(checkpoint.read_text()?.replace("acct", with: "other"))?
  assert history.resume(root, "acct", "acct") is Err(_)
  assert file.read_text()? == original
}

test empty_legacy_directory_and_linked_account { |ctx|
  let root = test.temp_dir(ctx)?
  (root / "chatgpt-2026-11-20").mkdir()?
  let empty = history.resume(root, "empty", "empty")?
  assert empty.saved.is_empty()
  let other = root / "elsewhere"
  other.mkdir()?
  fs.symlink(other, root / "chatgpt-link")?
  assert history.resume(root, "link", "link") is Err(_)
  for entry in fs.children(other)? { fail f"Unexpected file {entry.name}" }
}
