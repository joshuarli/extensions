use store

proc fixture(file: Path) {
  with db = sqlite.open(file)? {
    let _ = db.execute("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")?
    let _ = db.execute("CREATE TABLE posts (tweet_id TEXT PRIMARY KEY, json TEXT NOT NULL, raw_tweet TEXT, inserted INTEGER NOT NULL)")?
    let _ = db.execute("CREATE TABLE folders (id TEXT PRIMARY KEY, name TEXT NOT NULL, inserted INTEGER NOT NULL)")?
    let _ = db.execute("CREATE TABLE scan_state (key TEXT PRIMARY KEY, json TEXT NOT NULL)")?
    let _ = db.execute("INSERT INTO meta VALUES ('schema_version', '1')")?
    let _ = db.execute("INSERT INTO posts VALUES ('2', '{\"tweet_id\":\"2\"}', NULL, 1)")?
    let _ = db.execute("INSERT INTO posts VALUES ('1', '{\"tweet_id\":\"1\"}', '{\"rest_id\":\"1\"}', 0)")?
    let _ = db.execute("INSERT INTO folders VALUES ('f', 'Folder', 0)")?
    let _ = db.execute("INSERT INTO scan_state VALUES ('scan', '{\"reason\":\"complete\"}')")?
  }
}

test reads_rows_in_insertion_order_without_modifying_the_store { |ctx|
  let file = test.temp_dir(ctx)? / "bookmarks.db"
  fixture(file)
  let got = store.read(file)?
  assert got.posts.len() == 2 and got.posts[0].json == "{\"tweet_id\":\"1\"}"
  assert got.posts[0].raw_tweet == "{\"rest_id\":\"1\"}" and got.posts[1].raw_tweet == null
  assert got.folders == [store.Folder(id: "f", name: "Folder")]
  assert got.state_json == "{\"reason\":\"complete\"}"
}

test refuses_missing_database { |ctx|
  let file = test.temp_dir(ctx)? / "missing.db"
  assert store.read(file) is Err(_)
  assert !file.exists()?
}

test refuses_unknown_schema { |ctx|
  let file = test.temp_dir(ctx)? / "bookmarks.db"
  fixture(file)
  with db = sqlite.open(file)? {
    let _ = db.execute("UPDATE meta SET value = '2' WHERE key = 'schema_version'")?
  }
  assert store.read(file) is Err(_)
}

test refuses_corrupt_post_json { |ctx|
  let file = test.temp_dir(ctx)? / "bookmarks.db"
  fixture(file)
  with db = sqlite.open(file)? {
    let _ = db.execute("UPDATE posts SET json = 'invalid' WHERE tweet_id = '1'")?
  }
  assert store.read(file) is Err(_)
}

test reads_more_than_one_sqlite_response { |ctx|
  let file = test.temp_dir(ctx)? / "bookmarks.db"
  fixture(file)
  with db = sqlite.open(file)? {
    let text = json.encode({body: "x".repeat(1048576)?})?
    for i in range(17) {
      let _ = db.execute("INSERT INTO posts VALUES (?, '{}', ?, ?)", [f"row-{i}", text, 2 + i])?
    }
  }
  let posts = store.read(file)?.posts
  assert posts.len() == 19
  assert posts[18].raw_tweet?.byte_len() == 1048587
}
