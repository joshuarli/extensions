use migration
use store

pure row(id: Str) -> Result[Str, Error] {
  json.encode({tweet_id: id, sort_index: null, status: "available", folder_ids: [], observed_at: "now", raw_tweet: {rest_id: id}})?
}

test migrate_bom_and_recover_after_commit { |ctx|
  let root = test.temp_dir(ctx)?
  let file = root / "likes.json"
  let db = root / "likes.db"
  let legacy = "\u{feff}[" + row("2")? + "," + row("1")? + "]"
  file.write(legacy)
  (root / "folders.json").write("bookmarks only")
  migration.initialize(root, migration.Likes)
  let saved = store.read(db)?
  assert saved.posts.len() == 2
  assert saved.posts[0].raw_tweet == "{\"rest_id\":\"2\"}"
  assert !("raw_tweet" in saved.posts[0].json)
  assert saved.folders.is_empty()
  let backup = root / "likes.json.migrated"
  assert backup.read_text()? == legacy
  backup.rename(to: file)
  migration.initialize(root, migration.Likes)
  assert store.read(db)? == saved
  assert !file.exists()?
  assert (root / "folders.json").read_text()? == "bookmarks only"
}

test invalid_folder_rolls_back_import { |ctx|
  let root = test.temp_dir(ctx)?
  let posts = root / "bookmarks.json"
  posts.write("[" + row("1")? + "]")
  let folders = root / "folders.json"
  folders.write("broken")
  assert migration.initialize(root, migration.Bookmarks) is Err(_)
  assert posts.exists()? and folders.exists()?
  with db = sqlite.open(root / "bookmarks.db", mode: .ReadOnly)? {
    assert db.query("SELECT * FROM meta")?.rows.is_empty()
    assert db.query("SELECT * FROM posts")?.rows.is_empty()
  }
  folders.write("[{\"id\":\"a\",\"name\":\"A\"}]")
  migration.initialize(root, migration.Bookmarks)
  let recovered = store.read(root / "bookmarks.db")?
  assert recovered.posts.len() == 1
  assert recovered.folders == [store.Folder(id: "a", name: "A")]
}

test reject_linked_inputs_and_unknown_schema { |ctx|
  let root = test.temp_dir(ctx)?
  let path = root / "likes.json"
  let real = root / "source"
  real.write("[]")
  fs.symlink(real, path)
  assert migration.initialize(root, migration.Likes) is Err(_)
  assert path.is_symlink()?
  path.remove()
  path.write("[]")
  with db = sqlite.open(root / "likes.db")? {
    let _ = db.execute("INSERT INTO meta VALUES ('schema_version', '2')")?
  }
  assert migration.initialize(root, migration.Likes) is Err(_)
  assert path.read_text()? == "[]"
}

test commit_failure_preserves_legacy_sources { |ctx|
  let root = test.temp_dir(ctx)?
  let path = root / "bookmarks.db"
  migration.initialize(root, migration.Bookmarks)?
  with db = sqlite.open(path)? {
    let _ = db.execute("CREATE TABLE parent (id INTEGER PRIMARY KEY)")?
    let _ = db.execute("CREATE TABLE pending (id INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED)")?
    let _ = db.execute("CREATE TRIGGER reject_commit AFTER INSERT ON posts BEGIN INSERT INTO pending VALUES (1); END")?
  }
  let posts = root / "bookmarks.json"
  let folders = root / "folders.json"
  let original = "[" + row("7")? + "]"
  posts.write(original)?
  folders.write("[]")?
  assert migration.initialize(root, migration.Bookmarks) is Err(_)
  assert posts.read_text()? == original
  assert folders.read_text()? == "[]"
  assert store.read(path)?.posts.is_empty()
}
