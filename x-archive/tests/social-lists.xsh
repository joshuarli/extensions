use browser
use interruption
use progress
use social
use status

pure user_entry(id: Str, handle: Str) -> Map[Any] {
  {content: {entryType: "TimelineTimelineItem", itemContent: {user_results: {result: {__typename: "User", rest_id: id, core: {screen_name: handle, name: handle}}}}}}
}

pure list_page(users: List[Any], cursor: Str?) -> Map[Any] {
  var entries = users
  if let value = cursor {
    entries += [{content: {entryType: "TimelineTimelineCursor", cursorType: "Bottom", value}}]
  }
  {data: {user: {result: {timeline: {timeline: {instructions: [{type: "TimelineAddEntries", entries}]}}}}}}
}

test collects_and_publishes_both_lists { |ctx|
  let dir = test.temp_dir(ctx)?
  let home = path.absolute(ctx.file)?.parent().parent()
  let runner = home.parent() / "xsh/run"
  let driver = dir / "driver"
  driver.write(f"#!/bin/sh\nexec '{runner}' '{home}/fixtures/browser-driver.xsh' \"$@\"\n", mode: 0o755)
  (dir / "viewer").write("42")
  (dir / "handle").write("ada")
  let following = dir / "responses/Following"
  following.mkdir(parents: true)?
  (following / "first.json").write(json.encode(list_page([user_entry("1", "one"), user_entry("2", "two")], "cursor-bottom-1"))?)
  (following / "cursor-bottom-1.json").write(json.encode(list_page([user_entry("3", "three")], null))?)
  let followers = dir / "responses"
  followers.mkdir(parents: true)?
  (followers / "Followers.json").write(json.encode(list_page([user_entry("4", "four")], null))?)
  let signals = interruption.open()?
  let tab = browser.open(driver, dir.display(), "home", [], signals, "sign in")?
  let log = status.open()?
  let outcome = social.download(home.parent(), tab, dir / "out", null, log, progress.create(), true)?
  let _ = browser.close(tab)
  assert outcome.summary.following == 3
  assert outcome.summary.followers == 1
  assert outcome.summary.reason == "Following:complete, Followers:complete", outcome.summary.reason
  var folders: List[Path] = []
  for entry in fs.children(dir / "out/ada")? { folders += [entry.path] }
  assert folders.len() == 1
  let social_dir = folders[0]
  let following_json = (dir / "out/ada" / social_dir.name / "following.json").read_text()?
  assert "\"count\": 3" in following_json, following_json
  assert "\"handle\": \"three\"" in following_json, following_json
  let followers_json = (dir / "out/ada" / social_dir.name / "followers.json").read_text()?
  assert "\"count\": 1" in followers_json, followers_json
}
