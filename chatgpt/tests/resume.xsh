use history
use state

pure empty_media() -> history.Media {
  history.Media(downloaded: 0, failed: 0, skipped: 0, errors: [], oversized: [])
}

pure entry_for(chat: history.Chat, sha: Str) -> history.Entry {
  history.Entry(id: chat.id, title: chat.title, createdMs: chat.createdMs, updatedMs: chat.updatedMs, url: "https://chatgpt.com/c/" + chat.id, file: chat.id + ".md", sha256: sha, media: [])
}

test prepare_and_manifest_round_trip { |ctx|
  let root = test.temp_dir(ctx)?
  let prepared = history.prepare(root, "acct", "acct")?
  assert prepared.manifest.entries.is_empty()
  assert prepared.dir.exists()?
  let a = history.Chat(id: "a", title: "alpha", createdMs: 10, updatedMs: 20)
  let b = history.Chat(id: "b", title: "bravo", createdMs: 20, updatedMs: 30)
  let markdown_a = "# alpha\n\n## User\n\nhi\n"
  let entry = history.write_chat(prepared.dir, a, markdown_a, [])?
  assert entry.file == "a.md"
  assert entry.sha256 == bytes.from_text(markdown_a).sha256().hex()
  assert (prepared.dir / "a.md").read_text()? == markdown_a
  var manifest = history.upsert(prepared.manifest, entry)
  let index = history.index_of(manifest)
  assert index["a"].title == "alpha"
  assert index["a"].updated_ms == 20.0
  assert history.needs_fetch(index["a"], "alpha", 20.0) == false
  assert history.needs_fetch(index["a"], "renamed", 20.0)
  assert history.needs_fetch(index["a"], "alpha", 21.0)
  assert history.needs_fetch(null, "alpha", 20.0)
  assert history.find_entry(manifest, "missing") == null
  let active = history.Listing(chats: [a, b], pages: 2, enumerated: true)
  let archived = history.Listing(chats: [b], pages: 1, enumerated: true)
  let window = history.Window(field: history.Updated, since: 20, until: 30)
  let selected = history.select_chats(index, active.chats, window, 1)?
  assert [active.chats[pick.index] for pick in selected.todo] == [active.chats[1]]
  manifest = history.upsert(manifest, entry_for(b, "digest-b"))
  let saved = history.summarize(prepared.checkpoint, active, archived, false, manifest)?
  assert saved.entries.len() == 2
  assert saved.archived == 1
  assert saved.next.active.complete
  assert saved.next.archived.complete
  assert saved.next.active.scanned == 2.0
  history.publish_manifest(prepared.dir, saved, history.Details(createdAt: "2026-11-23T00:00:00Z", since: null, until: null, timeField: history.Updated, media: empty_media()))?
  let parsed = json.read(prepared.dir / "manifest.json")?
  assert json.get(parsed, ["version"])? == 2
  assert json.get(parsed, ["total"])? == 2
  assert json.get(parsed, ["archived"])? == 1
  let chats = json.get(parsed, ["chats"], null).require(List[Any])?
  assert chats.len() == 2
  assert json.get(chats[0], ["id"])? == "a"
  assert json.get(chats[0], ["file"])? == "a.md"
  assert json.get(chats[0], ["sha256"])? == entry.sha256
  let reread = history.prepare(root, "acct", "acct")?
  assert reread.manifest.entries.len() == 2
  assert reread.manifest.entries[0].id == "a"
  assert history.prepare(root, "acct", "different") is Err(_)
}

test prepare_rejects_other_account_manifest { |ctx|
  let root = test.temp_dir(ctx)?
  let first = history.prepare(root, "acct", "acct")?
  history.publish_manifest(first.dir, history.summarize(first.checkpoint, history.Listing(chats: [], pages: 0, enumerated: false), history.Listing(chats: [], pages: 0, enumerated: false), false, first.manifest)?, history.Details(createdAt: "2026-11-23T00:00:00Z", since: null, until: null, timeField: history.Updated, media: empty_media()))?
  let manifest_path = first.dir / "manifest.json"
  manifest_path.write(manifest_path.read_text()?.replace("acct", with: "other"))?
  assert history.prepare(root, "acct", "acct") is Err(_)
}

test read_manifest_ignores_pre_v2_manifest { |ctx|
  let root = test.temp_dir(ctx)?
  let prepared = history.prepare(root, "acct", "acct")?
  (prepared.dir / "manifest.json").write("{\"format\":\"chatgpt-archive\",\"version\":1,\"accountId\":\"acct\"}")?
  assert history.read_manifest(prepared.dir)?.entries.is_empty()
}
