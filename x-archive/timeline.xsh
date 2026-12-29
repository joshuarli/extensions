##! Bookmark and like scans have no author filter for conversation modules.

use model

pure invalid(detail: Str) -> Map[Any] {
  {valid: false, bookmarks: [], nextCursor: null, detail}
}

pure conversation_error(entry: Any) -> Str? {
  for item in model.items(entry, ["content", "items"]) {
    let tweet = model.unwrap(json.get(item, ["item", "itemContent", "tweet_results", "result"], null))
    if tweet.require(Map[Any]) is Err(_) { continue }
    let author = model.text(tweet, ["core", "user_results", "result", "rest_id"]) ?? model.text(tweet, ["legacy", "user_id_str"]) ?? ""
    if author != "" { return "conversation module requires an author filter" }
    if model.tombstone(tweet) { continue }
    let id = model.text(item, ["entryId"]) ?? "unknown"
    return f"conversation item \"{id}\" carries a tweet without an author id"
  }
  null
}

pure parse(value: Any, at: Str) -> Map[Any] {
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
        if raw.require(Map[Any]) is Ok(_) { row["raw_tweet"] = raw }
        posts += [row]
      } else if id.starts_with("profile-conversation-") {
        if let detail = conversation_error(entry) { return invalid(detail) }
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

## Likes use a user timeline but only the posts and paging fields are stored.
export pure likes(data: Any, at: Str) -> Map[Any] {
  let user = json.get(data, ["data", "user", "result"], null)
  if user.require(Map[Any]) is Err(_) { return invalid("response has no data.user.result") }
  let first = json.get(user, ["timeline", "timeline", "instructions"], null)
  if first != null { return parse(first, at) }
  guard let second = json.get(user, ["timeline_v2", "timeline", "instructions"]) else {
    let kind = model.text(user, ["__typename"]) ?? "missing"
    return invalid(f"no timeline instructions at timeline.timeline.instructions or timeline_v2.timeline.instructions (result __typename={kind})")
  }
  parse(second, at)
}
