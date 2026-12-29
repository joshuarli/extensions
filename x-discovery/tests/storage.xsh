use database
use pages
use links
use records

test read_both_layouts_and_verify_before_replacement {
  let db = sqlite.memory()?
  let _ = db.execute("CREATE TABLE raw_pages(run_id TEXT, page INTEGER, json BLOB, PRIMARY KEY(run_id,page))")?
  for i in range(34) {
    let raw = json.encode({value: "桜", index: i})?
    if i == 0 {
      let _ = db.execute("INSERT INTO raw_pages VALUES('run', ?, ?)", [i, raw])?
    } else {
      let data = compression.compress(bytes.from_text(raw), .Zlib)?
      let _ = db.execute("INSERT INTO raw_pages VALUES('run', ?, ?)", [i * 2, data])?
    }
  }
  assert json.get(pages.read(db, "run", 0)?, ["value"])? == "桜"
  assert json.get(pages.read(db, "run", 66)?, ["index"])? == 33
  let _ = db.execute("INSERT INTO raw_pages VALUES('run', 99, ?)", [b"corrupt"])?
  assert pages.compact(db, "run") is Err(_)
  assert db.query("SELECT count(*) FROM raw_pages")?.rows[0][0] == 35
  let _ = db.execute("DELETE FROM raw_pages WHERE page=99")?
  assert pages.compact(db, "run")? == 34
  assert db.query("SELECT count(*) FROM raw_pages")?.rows[0][0] == 0
  assert db.query("SELECT count(*) FROM raw_page_blocks")?.rows[0][0] == 2
  assert pages.read(db, "run", 1)? == null
  assert json.get(pages.read(db, "run", 66)?, ["index"])? == 33
  db.close()
}

test link_checks_stay_on_project_hosts { |ctx|
  let url = "https://example.org/item"
  let link = records.Resource(url:, host: "example.org", dedupe_key: url, source_tweet_id: "1", association: records.Entity, display_url: url)
  let response = {status: 302, reason: "Redirect", bytes: 0, headers: [{name: "Location", value: "http://127.0.0.1/"}], url: url, effective_url: url, redirect_count: 0, body: b"", truncated: false}
  test.mock(ctx, "net.request", {url: url, method: "HEAD"}, Ok(response))
  let result = links.check([link], ["example.org"])?
  assert result[0]["status"] == null
  assert result[0]["accessible"] == false
}

test reads_node_zlib_numbered_block {
  let db = sqlite.memory()?
  let _ = db.execute("CREATE TABLE raw_pages(run_id TEXT, page INTEGER, json BLOB)")?
  let _ = db.execute("CREATE TABLE raw_page_blocks(run_id TEXT, block_index INTEGER, pages BLOB, page_count INTEGER)")?
  let blob = "eJxjYmBg4GRgYBBgYGCoVspJTU9MrlSyUnq2cI5SLTcDAwMPWDw1L0XJqqSoNLUWANKkCvI=".base64_decode()?
  let _ = db.execute("INSERT INTO raw_page_blocks VALUES ('old',0,?,2)", [blob])?
  assert json.get(pages.read(db, "old", 9)?, ["legacy"])? == "桜"
  assert json.get(pages.read(db, "old", 11)?, ["end"])? == true
  db.close()
}

test offline_setup_leaves_legacy_collection_tables_untouched {
  let db = sqlite.memory()?
  let _ = db.execute("CREATE TABLE raw_pages(run_id TEXT, page INTEGER, json TEXT)")?
  let _ = db.execute("INSERT INTO raw_pages VALUES('old', 2, '{}')")?
  database.offline(db)
  database.offline(db)
  let tables = db.query("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")?.rows
  assert [row[0].require(Str)? for row in tables] == ["derivations", "posts", "raw_pages", "runs"]
  let page = db.query("SELECT json,typeof(json) FROM raw_pages")?.rows[0]
  assert page[0] == "{}" and page[1] == "text"
  db.close()
}
