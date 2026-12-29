use browser
use collect
use interruption
use progress
use status

type Bench = {dir: Path, driver: Path, root: Path, signals: SqliteDb}

proc bench(ctx: TestContext) -> Result[Bench, Error] {
  let dir = test.temp_dir(ctx)?
  let home = path.absolute(ctx.file)?.parent().parent()
  let runner = home.parent() / "xsh/run"
  let driver = dir / "driver"
  driver.write(f"#!/bin/sh\nexec '{runner}' '{home}/fixtures/browser-driver.xsh' \"$@\"\n", mode: 0o755)
  (dir / "viewer").write("42")
  (dir / "handle").write("ada")
  Bench(dir:, driver:, root: home.parent(), signals: interruption.open()?)
}

pure page(id: Str, cursor: Str?) -> Map[Any] {
  let tweet = {entryId: "tweet-" + id, sortIndex: id, content: {itemContent: {tweet_results: {result: {rest_id: id, legacy: {full_text: "post " + id}}}}}}
  var entries: List[Any] = [tweet]
  if let value = cursor { entries += [{entryId: "cursor-bottom-1", content: {value}}] }
  {data: {bookmark_timeline_v2: {timeline: {instructions: [{type: "TimelineAddEntries", entries}]}}}}
}

proc write_page(dir: Path, operation: Str, key: Str, value: Map[Any]) -> Result[Unit, Error] {
  let folder = dir / "responses" / operation
  folder.mkdir(parents: true)?
  (folder / f"{key}.json").write(json.encode(value)?)
  Ok(())
}

test collects_bookmark_pages_until_the_cursor_ends { |ctx|
  let b = bench(ctx)?
  write_page(b.dir, "Bookmarks", "first", page("42", "cursor-bottom-1"))?
  write_page(b.dir, "Bookmarks", "cursor-bottom-1", page("43", null))?
  let tab = browser.open(b.driver, b.dir.display(), "i/bookmarks", ["Bookmarks"], b.signals, "sign in")?
  let log = status.open()?
  let outcome = collect.bookmarks(tab, b.root, b.dir / "store", "42", log, progress.create())?
  let _ = browser.close(tab)
  assert outcome.state.bookmarks == "complete"
  assert outcome.state.folders == "not_checked"
  assert outcome.state.reason == "folder_query_not_captured", outcome.state.reason
  assert outcome.state.cursors.is_empty()
  assert collect.count_posts(b.root, b.dir / "store", "bookmarks")? == 2
}

test collects_likes_and_refuses_uncaptured_likes { |ctx|
  let b = bench(ctx)?
  let tab = browser.open(b.driver, b.dir.display(), "i/bookmarks", ["Bookmarks"], b.signals, "sign in")?
  let log = status.open()?
  match collect.likes(tab, b.root, b.dir / "store", "42", log, progress.create()) {
    Err(e) => assert e.message == "The likes request was never captured. Open https://x.com/i/history/likes once in this browser, then try again.", e.message
    Ok(_) => fail "expected the uncaptured-likes failure"
  }
  let instructions = [{type: "TimelineAddEntries", entries: [{entryId: "tweet-9", sortIndex: "9", content: {itemContent: {tweet_results: {result: {rest_id: "9", legacy: {full_text: "liked"}}}}}}]}]
  let likes_page = {data: {user: {result: {timeline_v2: {timeline: {instructions}}}}}}
  (b.dir / "responses").mkdir()?
  (b.dir / "responses/Likes.json").write(json.encode(likes_page)?)
  let outcome = collect.likes(tab, b.root, b.dir / "store", "42", log, progress.create())?
  let _ = browser.close(tab)
  assert outcome.state.likes == "complete"
  assert collect.count_posts(b.root, b.dir / "store", "likes")? == 1
}
