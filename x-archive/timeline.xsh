##! Decode collection pages and author-filtered profile samples.

use model

pure invalid(detail: Str) -> Map[Any] {
  {valid: false, bookmarks: [], nextCursor: null, detail}
}

pure conversation(entry: Any, at: Str, target: Str?) -> Result[List[Any], Error] {
  var posts: List[Any] = []
  let order = model.text(entry, ["sortIndex"])
  for item in model.items(entry, ["content", "items"]) {
    let raw = json.get(item, ["item", "itemContent", "tweet_results", "result"], null)
    let tweet = model.unwrap(raw)
    if tweet.require(Map[Any]) is Err(_) { continue }
    let author = model.text(tweet, ["core", "user_results", "result", "rest_id"]) ?? model.text(tweet, ["legacy", "user_id_str"]) ?? ""
    let id = model.text(item, ["entryId"])
    if author == "" {
      if model.tombstone(tweet) { continue }
      let label = id ?? "unknown"
      fail f"conversation item \"{label}\" carries a tweet without an author id"
    }
    if target == null { fail "conversation module requires an author filter" }
    if author != target { continue }
    let fallback = (id ?? "").split("-tweet-")[-1]
    if fallback == "" { fail "conversation item has no tweet id in its entryId" }
    let error = f"conversation item \"{id ?? ""}\" did not match the tweet shape"
    guard let post = model.normalize(raw, at, fallback, order) else { fail error }
    if post["tweet_id"] == "" { fail error }
    posts += [post]
  }
  posts
}

pure parse(value: Any, at: Str, target: Str? = null) -> Map[Any] {
  guard let instructions = value.require(List[Any]) else { return invalid("timeline instructions are missing or not an array") }
  var posts: List[Any] = []
  var cursor: Str? = null
  var terminated = false
  for instruction in instructions {
    let kind = model.text(instruction, ["type"]) ?? "unknown"
    if kind == "TimelineTerminateTimeline" { terminated = true; continue }
    if kind == "TimelineClearCache" { continue }
    var entries: List[Any] = []
    if kind == "TimelineAddEntries" {
      guard let added = json.get(instruction, ["entries"], null).require(List[Any]) else {
        return invalid("\"TimelineAddEntries\" instruction has no entries array")
      }
      entries = added
    } else if kind in ["TimelineReplaceEntry", "TimelinePinEntry"] {
      entries = [json.get(instruction, ["entry"], null)]
    } else {
      return invalid(f"unsupported instruction \"{kind}\"")
    }
    for entry in entries {
      if entry.require(Map[Any]) is Err(_) { return invalid("stream contained a non-object entry") }
      let id = model.text(entry, ["entryId"]) ?? ""
      if id == "" { return invalid("timeline entry has no entryId") }
      if id.starts_with("tweet-") {
        let error = f"entry \"{id}\" did not match the tweet shape"
        let item = json.get(entry, ["content", "itemContent"], null)
        if id == "tweet-" or item.require(Map[Any]) is Err(_) { return invalid(error) }
        let raw = json.get(item, ["tweet_results", "result"], null)
        guard let post = model.normalize(raw, at, id[6..], model.text(entry, ["sortIndex"])) else { return invalid(error) }
        if post["tweet_id"] == "" { return invalid(error) }
        var row = post
        if target == null and raw.require(Map[Any]) is Ok(_) { row["raw_tweet"] = raw }
        posts += [row]
      } else if id.starts_with("profile-conversation-") {
        match conversation(entry, at, target) {
          Ok(rows) => posts += rows
          Err(e) => return invalid(e.message)
        }
      } else if id.starts_with("cursor-bottom-") {
        cursor = model.text(entry, ["content", "value"])
        if (cursor ?? "") == "" { return invalid(f"cursor entry \"{id}\" has no content.value") }
      }
    }
  }
  {valid: true, bookmarks: posts, nextCursor: cursor, terminated}
}

## Collection, current and legacy bookmark envelopes share the same entry rules.
export pure bookmarks(data: Any, at: Str) -> Map[Any] {
  for key in ["bookmark_timeline_v2", "bookmark_timeline", "bookmark_collection_timeline"] {
    let instructions = json.get(data, ["data", key, "timeline", "instructions"], null)
    if instructions != null { return parse(instructions, at) }
  }
  parse(null, at)
}

## Likes omit the author filter. Profile samples select only the named author's module posts.
export pure user_page(data: Any, at: Str, target: Str? = null) -> Map[Any] {
  let user = json.get(data, ["data", "user", "result"], null)
  if user.require(Map[Any]) is Err(_) { return invalid("response has no data.user.result") }
  let first = json.get(user, ["timeline", "timeline", "instructions"], null)
  if first != null { return parse(first, at, target) }
  guard let second = json.get(user, ["timeline_v2", "timeline", "instructions"]) else {
    let kind = model.text(user, ["__typename"]) ?? "missing"
    return invalid(f"no timeline instructions at timeline.timeline.instructions or timeline_v2.timeline.instructions (result __typename={kind})")
  }
  parse(second, at, target)
}
