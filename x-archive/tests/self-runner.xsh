test downloads_bookmarks_and_social_lists_end_to_end { |ctx|
  let dir = test.temp_dir(ctx)?
  let home = path.absolute(ctx.file)?.parent().parent()
  let runner = home.parent() / "xsh/run"
  let driver = dir / "driver"
  driver.write(f"#!/bin/sh\nexec '{runner}' '{home}/fixtures/browser-driver.xsh' \"$@\"\n", mode: 0o755)
  (dir / "viewer").write("42")
  (dir / "handle").write("ada")
  let tweet = {entryId: "tweet-42", sortIndex: "42", content: {itemContent: {tweet_results: {result: {rest_id: "42", legacy: {full_text: "hello"}}}}}}
  let bookmarks = dir / "responses/Bookmarks"
  bookmarks.mkdir(parents: true)?
  (bookmarks / "first.json").write(json.encode({data: {bookmark_timeline_v2: {timeline: {instructions: [{type: "TimelineAddEntries", entries: [tweet]}]}}}})?)
  let user = {content: {entryType: "TimelineTimelineItem", itemContent: {user_results: {result: {__typename: "User", rest_id: "7", core: {screen_name: "sam", name: "Sam"}}}}}}
  let list_page = {data: {user: {result: {timeline: {timeline: {instructions: [{type: "TimelineAddEntries", entries: [user]}]}}}}}}
  (dir / "responses").mkdir(parents: true)?
  (dir / "responses/Following.json").write(json.encode(list_page)?)
  (dir / "responses/Followers.json").write(json.encode(list_page)?)
  let binary = e"DL_XSH"?
  let summary_file = dir / "summary.json"
  let options = json.encode({kind: "self", batches: [], profileOptions: [], action: "download", render: false, maxMediaBytes: 0, out: (dir / "out").display(), backend: "helium", session: null, cdpUrl: dir.display()})?
  let env = {X_ARCHIVE_SHADOWDRIVER: driver.display(), X_ARCHIVE_SUMMARY_FILE: summary_file.display(), X_ARCHIVE_STATE: (dir / "state").display()}
  let child = process.capture(process.command_argv(binary, [binary, "self.xsh", options], env:))?
  assert child.status.ok, child.stderr.decode_lossy()
  let summaries = json.decode(summary_file.read_text()?)?.require(List[Any])?
  assert summaries.len() == 1
  let item = summaries[0].require(Map[Any])?
  assert (json.get(item, ["posts"])?) == 1
  assert (json.get(item, ["collectionReason"])?) == "folder_query_not_captured", json.encode(item)?
  assert json.get(item, ["failures"])?.require(List[Any])?.len() == 1, json.encode(item)?
  var folders: List[Path] = []
  for entry in fs.children(dir / "out/ada")? { folders += [entry.path] }
  assert folders.len() == 2
  for folder in folders {
    if folder.name.starts_with("bookmarks-") {
      assert (folder / "bookmarks.json").exists()?
      assert (folder / "debug.json").exists()?
    } else {
      assert (folder / "following.json").exists()?
    }
  }
}
