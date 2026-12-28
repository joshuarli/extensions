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

test refuses_raw_payloads_and_media {
  let text = "{\"tweet_id\":\"1\",\"sort_index\":null,\"status\":\"available\",\"folder_ids\":[],\"observed_at\":\"t\"}"
  let raw = store.Snapshot(posts: [store.Post(json: text, raw_tweet: "{}")], folders: [], state_json: null)
  assert assemble.bookmarks(raw, "42", "t") is Err(_)
  let with_media = text.replace("\"observed_at\":\"t\"", with: "\"observed_at\":\"t\",\"media\":[{}]")
  let media = store.Snapshot(posts: [store.Post(json: with_media, raw_tweet: null)], folders: [], state_json: null)
  assert assemble.bookmarks(media, "42", "t") is Err(_)
}
