##! Decode one home timeline, preserving per-entry and per-module accounting.

use model

type Accounting = {total: Int, posts: Int, cursors: Int, nonPost: Int, unavailable: Int, unsupported: Int, postBearingUnsupported: Int, modulePosts: Int}
enum Item { Post(Map[Any]), Unavailable, Unsupported, NonPost }

pure relationship(post: model.Post) -> Map[Any] {
  let repost = model.text(post, ["repost_of"]) ?? ""
  if repost != "" { return {kind: "repost", source_tweet_id: repost, source_handle: null} }
  let quote = model.text(post, ["quoted_tweet", "tweet_id"]) ?? ""
  if quote != "" {
    let handle = model.text(post, ["quoted_tweet", "author", "screen_name"])
    return {kind: "quote", source_tweet_id: quote, source_handle: handle}
  }
  let reply = model.text(post, ["in_reply_to_tweet_id"]) ?? ""
  if reply != "" { return {kind: "reply", source_tweet_id: reply, source_handle: null} }
  {kind: "original", source_tweet_id: null, source_handle: null}
}

pure metric(content: Any, key: Str) -> Any {
  let value = json.get(content, ["legacy", key], null)
  if value.require(Int) is Ok(_) or value.require(Float) is Ok(_) { value } else { 0 }
}

pure decode(result: Any, at: Str, entry: Str?) -> Item {
  if result == null { return NonPost }
  if result.require(Map[Any]) is Err(_) { return Unsupported }
  let tweet = model.unwrap(result)
  if tweet.require(Map[Any]) is Err(_) or model.tombstone(tweet) { return Unavailable }
  let author = json.get(tweet, ["core", "user_results", "result"], null)
  let kind = model.text(author, ["__typename"])
  if kind != null and kind != "User" and (model.text(author, ["rest_id"]) ?? "") == "" and (model.text(author, ["legacy", "screen_name"]) ?? "") == "" {
    return Unavailable
  }
  guard let post = model.normalize(result, at) else { return Unsupported }
  if post["status"] == "unavailable" { return Unavailable }
  let repost = model.reposted_result(tweet)
  let source = if repost == null { tweet } else { model.unwrap(repost) }
  if source.require(Map[Any]) is Err(_) { return Unavailable }
  let id = model.text(post, ["author", "user_id"]) ?? ""
  let handle = model.text(post, ["author", "screen_name"]) ?? ""
  if id == "" or handle == "" { return Unsupported }
  let urls: List[Any] = collect {
    for link in model.items(post, ["entities", "urls"]) {
      let url = model.text(link, ["expanded_url"]) ?? model.text(link, ["url"]) ?? ""
      if url != "" { yield {url, display_url: model.text(link, ["display_url"]) ?? url} }
    }
  }
  let tweet_id = model.text(post, ["tweet_id"]) ?? ""
  Post({
    tweet_id, author_id: id, author_handle: handle, author_name: model.text(post, ["author", "name"]),
    created_at: model.text(post, ["created_at"]) ?? "", full_text: post["full_text"],
    lang: model.text(post, ["lang"]) ?? "", urls,
    favorite_count: metric(source, "favorite_count"),
    retweet_count: metric(source, "retweet_count"),
    relationship: relationship(post), entry_id: entry ?? f"tweet-{tweet_id}", observed_at: at,
  })
}

pure invalid(accounting: Accounting, detail: Str) -> Map[Any] { {valid: false, accounting, detail} }

## A malformed post-bearing entry invalidates the page while retaining its accounting.
export pure parse(data: Any, at: Str) -> Map[Any] {
  var counts = Accounting(total: 0, posts: 0, cursors: 0, nonPost: 0, unavailable: 0, unsupported: 0, postBearingUnsupported: 0, modulePosts: 0)
  guard let instructions = json.get(data, ["data", "home", "home_timeline_urt", "instructions"], null).require(List[Any]) else {
    return invalid(counts, "Home timeline instructions are missing or not an array; no TimelineAddEntries instruction could be read.")
  }
  let additions = [item for item in instructions if model.text(item, ["type"]) == "TimelineAddEntries"]
  if additions.is_empty() { return invalid(counts, "Home timeline response has no TimelineAddEntries instruction.") }
  guard let entries = json.get(additions[0], ["entries"], null).require(List[Any]) else {
    return invalid(counts, "Home timeline TimelineAddEntries has no entries array.")
  }
  counts.total = entries.len()
  var posts: List[Map[Any]] = []
  var cursor: Str? = null
  for entry in entries {
    if entry.require(Map[Any]) is Err(_) { return invalid(counts, "Home timeline contains a non-object entry.") }
    let content = json.get(entry, ["content"], null)
    let kind = model.text(content, ["entryType"])
    let id = model.text(entry, ["entryId"])
    let grouped = kind == "TimelineTimelineModule"
    var items: List[Item] = []
    if kind == "TimelineTimelineCursor" {
      counts.cursors += 1
      if model.text(content, ["cursorType"]) == "Bottom" { cursor = model.text(content, ["value"]) }
      continue
    } else if kind == "TimelineTimelineItem" {
      if (id ?? "").starts_with("promoted-") { counts.nonPost += 1; continue }
      items += [decode(json.get(content, ["itemContent", "tweet_results", "result"], null), at, id)]
    } else if grouped {
      guard let children = json.get(content, ["items"], null).require(List[Any]) else {
        counts.postBearingUnsupported += 1
        continue
      }
      for index, child in children {
        let key = model.text(child, ["entryId"]) ?? (id ?? "module") + f":{index}"
        items += [decode(json.get(child, ["item", "itemContent", "tweet_results", "result"], null), at, key)]
      }
    } else { counts.unsupported += 1; continue }
    for item in items {
      match item {
        Post(post) => {
          posts += [post]
          counts.posts += 1
          if grouped { counts.modulePosts += 1 }
        }
        Unavailable => { counts.unavailable += 1 }
        Unsupported => { counts.postBearingUnsupported += 1 }
        NonPost => { counts.nonPost += 1 }
      }
    }
  }
  if counts.postBearingUnsupported > 0 {
    return invalid(counts, f"Home timeline contains {counts.postBearingUnsupported} post-bearing entries that no decoder understands.")
  }
  {valid: true, posts, nextCursor: cursor, accounting: counts}
}
