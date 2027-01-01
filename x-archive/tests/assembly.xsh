use bookmark
use assemble
use store

test assembles_saved_bookmarks_like_reference { |ctx|
  let file = path.absolute(ctx.file)?.parent().parent() / "fixtures/assembly.json"
  let fixture = json.read(file)?
  let values = json.get(fixture, ["posts"])?.require(List[Any])?
  var posts: List[store.Post] = []
  for value in values { posts += [store.Post(json: json.encode(value)?, raw_tweet: null)] }
  let folders = json.get(fixture, ["folders"])?.require(List[store.Folder])?
  let state = json.encode(json.get(fixture, ["state"])?)?
  let snapshot = store.Snapshot(posts:, folders:, state_json: state)
  let archive = assemble.bookmarks(snapshot, "42", "2026-01-01T00:00:00.000Z")?
  assert json.encode(archive)? == json.encode(json.get(fixture, ["expected"])?)?
}

test retains_unrecognized_payloads_and_counts_missing_media {
  let text = "{\"tweet_id\":\"1\",\"sort_index\":null,\"status\":\"available\",\"folder_ids\":[],\"observed_at\":\"t\"}"
  let raw = store.Snapshot(posts: [store.Post(json: text, raw_tweet: "{}")], folders: [], state_json: null)
  assert assemble.bookmarks(raw, "42", "t")?.bookmarks[0]["raw_tweet"] == json.decode("{}")?
  let with_media = text.replace("\"observed_at\":\"t\"", with: "\"observed_at\":\"t\",\"media\":[{}]")
  let media = store.Snapshot(posts: [store.Post(json: with_media, raw_tweet: null)], folders: [], state_json: null)
  assert json.get(assemble.likes(media, "42", "t")?.archive, ["export_metadata", "stats", "media_missing"])? == 1
}

proc post(value: Any) -> Result[store.Post, Error] {
  let fields = value.require(Map[Any])?
  let raw = if "raw_tweet" in fields { json.encode(fields["raw_tweet"])? } else { null }
  store.Post(json: json.encode(fields.remove("raw_tweet"))?, raw_tweet: raw)
}

test merge_and_assemble_against_typescript { |ctx|
  let root = path.absolute(ctx.file)?.parent().parent()
  let reference = root / "reference.mjs"
  let file = test.temp_dir(ctx)? / "archive.json"
  let result = run.capture --text node $reference $file
  assert result.status.ok, result.stderr
  let input = json.read(file)?.require(Map[Any])?
  let before = post(input["post"])?
  let merged = bookmark.merge(before, post(input["missing"])?, "new")?
  assert json.decode(merged.json)? == input["merged"]
  let refreshed = bookmark.merge(before, post(input["refreshed"])?, null)?
  assert json.decode(refreshed.json)? == input["preserved"]
  let raw = post(input["tweet"])?
  assert bookmark.merge(before, raw, null) is Err(_)
  let fixture = json.read(root / "fixtures/assembly.json")?
  let values = json.get(fixture, ["posts"])?.require(List[Any])?
  var no_index = input["tweet"].require(Map[Any])?.remove("raw_tweet")
  no_index["tweet_id"] = "29"
  no_index["sort_index"] = null
  let posts = [merged, post(no_index)?, raw] + [post(value)? for value in values]
  let folders = json.get(fixture, ["folders"])?.require(List[store.Folder])?
  let state = json.encode(json.get(fixture, ["state"])?)?
  let snapshot = store.Snapshot(posts:, folders:, state_json: state)
  let likes = store.Snapshot(posts:, folders: [], state_json: null)
  assert json.decode(json.encode(assemble.bookmarks(snapshot, "42", "t")?)?)? == input["bookmarks"]
  assert json.decode(json.encode(assemble.likes(likes, "42", "t")?.archive)?)? == input["likes"]
}

test null_indices_follow_empty_and_nonempty_indices {
  let keys: List[Str?] = [null, "a", null, "b", ""]
  var posts: List[store.Post] = []
  for i, key in keys {
    let row: Map[Any] = {tweet_id: f"{i}", sort_index: key, status: "available", folder_ids: [], observed_at: "now"}
    posts += [store.Post(json: json.encode(row)?, raw_tweet: null)]
  }
  let snapshot = store.Snapshot(posts:, folders: [], state_json: null)
  let result = assemble.bookmarks(snapshot, "42", "t", defer_unsupported: true)?
  assert [row["tweet_id"].require(Str)? for row in result.bookmarks] == ["3", "1", "4", "0", "2"]
}
