use seed
use store

type Server = {endpoint: Str, stop: Path, pid: Int}

proc start_server(root: Path, dir: Path, suite: Path, dumps: Map[Any]) -> Result[Server, Error] {
  let port_file = dir / "port"
  let stop = dir / "stop"
  let config = dir / "config.json"
  config.write(json.encode({suite: suite.display(), dumps: dumps})?)
  let server = root / "x-archive/fixtures/cdp-server.xsh"
  let runner = root / "xsh/run"
  let child = process.spawn(process.command_argv(runner, [runner.display(), server.display(), port_file.display(), config.display(), stop.display()]))?
  for _ in range(50) {
    if port_file.exists()? { return Ok(Server(endpoint: port_file.read_text()?.trim(), stop: stop, pid: child.pid)) }
    time.sleep(50ms)
  }
  process.kill(child.pid, signal: "TERM")
  fail "CDP fixture server did not start"
}

test seeds_bookmarks_and_likes_from_helium_indexeddb { |ctx|
  let dir = test.temp_dir(ctx)?
  let root = path.absolute(ctx.file)?.parent().parent().parent()
  let suite = dir / "suite"
  suite.mkdir(parents: true)?
  let dump_text = r"""{
    "bookmarks": {
      "records": [{"tweet_id": "101", "sort_index": "10", "status": "available", "folder_ids": ["f1"], "observed_at": "now", "full_text": "from Helium"}],
      "folders": [{"id": "f1", "name": "Favorites"}],
      "state": {"started_at": "2026-01-01T00:00:00.000Z", "updated_at": "2026-01-01T00:00:00.000Z", "bookmarks": "complete", "folders": "complete", "likes": "complete", "reason": "complete", "cursors": {}}
    },
    "likes": {
      "records": [{"tweet_id": "202", "sort_index": "20", "status": "available", "folder_ids": [], "observed_at": "now", "full_text": "liked in Helium"}],
      "state": {"started_at": "2026-01-01T00:00:00.000Z", "updated_at": "2026-01-01T00:00:00.000Z", "likes": "complete", "reason": "complete", "cursors": {}}
    }
  }"""
  let dumps = json.decode(dump_text)?.require(Map[Any])?.require(Map[Any])?
  let server = start_server(root, dir, suite, dumps)?
  defer {
    server.stop.write("stop")
    process.kill(server.pid, signal: "TERM")
  }
  let state_dir = dir / "state"
  let report = seed.seed_from_helium(root, "http://" + server.endpoint, "42", suite, state_dir)?
  assert report.bookmarks.records == 1
  assert report.bookmarks.added == 1
  assert report.bookmarks.updated == 0
  let saved = store.read(state_dir / "bookmarks.db")?
  assert saved.folders == [store.Folder(id: "f1", name: "Favorites")]
  assert json.get(json.decode(saved.state_json ?? "null")?, ["reason"])?.require(Str)? == "complete"
  assert report.likes.records == 1
  assert report.likes.added == 1
  assert store.read(state_dir / "likes.db")?.state_json != null
  with db = sqlite.open(state_dir / "bookmarks.db", mode: .ReadWrite)? {
    let _ = db.execute("UPDATE scan_state SET json = ? WHERE key = 'scan'", [(saved.state_json ?? "").replace("complete", with: "partial")])?
  }
  let again = seed.seed_from_helium(root, "http://" + server.endpoint, "42", suite, state_dir)?
  let current = store.read(state_dir / "bookmarks.db")?
  assert json.get(json.decode(current.state_json ?? "null")?, ["reason"])?.require(Str)? == "partial"
  assert again.bookmarks.records == 1
  assert again.bookmarks.added == 0
  assert again.bookmarks.updated == 1
  assert again.likes.records == 1
  assert again.likes.added == 0
  assert again.likes.updated == 1
}
