##! Normalize X GraphQL posts and timelines into archive records.

## One archived post. Keys follow posts.json schema version 2.
export type Post = Map[Any]

## Pack a raw X payload for storage as "gz:" plus base64 zlib bytes.
export proc pack_raw(raw: Str?) -> Result[Str?, Error] {
  if raw == null or raw == "" { return null }
  tempdir dir {
    (dir / "raw").write(bytes.from_text(raw?))
    compression.transform(dir / "raw", dir / "packed", format: "zlib", level: 6)?
    "gz:" + (dir / "packed").read_bytes()?.base64()
  }
}

## Unpack a stored raw payload; plain values from older archives pass through.
export proc unpack_raw(packed: Str?) -> Result[Str?, Error] {
  if packed == null or !packed.starts_with("gz:") { return packed }
  tempdir dir {
    (dir / "packed").write(packed[3..].base64_decode()?)
    compression.transform(dir / "packed", dir / "raw", format: "zlib", decode: true)?
    (dir / "raw").read_text()?
  }
}
## Normalized fields and the X payload they came from.
export type Saved = {id: Str, post: Post, raw: Str?}
## One decoded page. strangers holds the other side of reply conversations.
export type Page = {own: List[Saved], strangers: List[Saved], next: Str?, ended: Bool}

## A string at a JSON path, or null for anything else.
export pure text(value: Any, keys: List[Any]) -> Str? { json.get(value, keys, null).require(Str?) ?? null }

## An integer at a JSON path, or null for anything else.
export pure count(value: Any, keys: List[Any]) -> Int? { json.get(value, keys, null).require(Int?) ?? null }

## A list at a JSON path, empty for anything else.
export pure items(value: Any, keys: List[Any]) -> List[Any] { json.get(value, keys, null).require(List[Any]) ?? [] }

## First non-null value at any of the given paths.
export pure first(value: Any, choices: List[List[Any]]) -> Any {
  for keys in choices {
    let found = json.get(value, keys, null)
    return found if found != null
  }
  null
}

pure first_text(value: Any, choices: List[List[Any]]) -> Str? {
  for keys in choices {
    let found = text(value, keys)
    return found if found != null
  }
  null
}

## Recognize unavailable results before deciding whether a missing id is an error.
export pure tombstone(tweet: Any) -> Bool { (text(tweet, ["__typename"]) ?? "") in ["TweetTombstone", "TweetUnavailable"] }

## Unwrap a single visibility or preview container.
export pure unwrap(result: Any) -> Any {
  if (text(result, ["__typename"]) ?? "") in ["TweetWithVisibilityResults", "TweetPreviewDisplay"] {
    json.get(result, ["tweet"], null).require(Map[Any]) ?? null
  } else { result.require(Map[Any]) ?? null }
}

pure unavailable(id: Str, sort_index: Str?, reason: Str, at: Str) -> Post {
  {tweet_id: id, sort_index, status: "unavailable", unavailable_reason: reason, folder_ids: [], observed_at: at, first_seen_at: at}
}

pure photo_format(url: Str) -> Str {
  let found = rx"\.([A-Za-z0-9]{2,5})(?:$|\?)".captures(url)
  let format = if found.len() > 1 { found[1].lower() } else { "jpg" }
  if format == "jpeg" { "jpg" } else { format }
}

pure attachments(content: Any) -> List[Any] {
  let raw = first(content, [["legacy","extended_entities","media"], ["legacy","entities","media"]])
  let out: List[Any] = collect {
    for value in items(raw, []) {
      let kind = text(value, ["type"])
      let base = text(value, ["media_url_https"])
      var item: Map[Any] = {type: kind, url: base, alt_text: text(value, ["ext_alt_text"])}
      if kind == "photo" and base != null and base != "" { item["url"] = f"{base}?format={photo_format(base)}&name=orig" }
      let width = count(value, ["original_info", "width"]) ?? 0
      let height = count(value, ["original_info", "height"]) ?? 0
      if width > 0 and height > 0 {
        item["width"] = width
        item["height"] = height
      }

      if kind == "video" or kind == "animated_gif" {
        let duration = count(value, ["video_info", "duration_millis"]) ?? 0
        item["thumbnail_url"] = base
        item["duration_ms"] = if duration == 0 { null } else { duration }
        let mp4 = items(value, ["video_info", "variants"]) |> where text(., ["content_type"]) == "video/mp4"
        let ranked = mp4 |> sort-by(desc: true) count(., ["bitrate"]) ?? 0
        item["variants"] = [
          {bitrate: count(v, ["bitrate"]) ?? 0, content_type: "video/mp4", url: text(v, ["url"])}
          for v in ranked
        ]
      }

      yield item
    }
  }
  out
}

pure entities(content: Any) -> Any {
  let source = first(content, [["note_tweet","note_tweet_results","result","entity_set"], ["legacy","entities"]])
  {
    urls: [{url: text(v, ["url"]), expanded_url: text(v, ["expanded_url"]), display_url: text(v, ["display_url"])} for v in items(source, ["urls"])],
    hashtags: [text(v, ["text"]) for v in items(source, ["hashtags"]) if text(v, ["text"]) != null],
    mentions: [{screen_name: text(v, ["screen_name"]), user_id: text(v, ["id_str"])} for v in items(source, ["user_mentions"])],
  }
}

pure card(content: Any, tweet: Any) -> Any {
  let source = first({content, tweet}, [["content","card","legacy"], ["tweet","card","legacy"]])
  return null if source.require(Map[Any]) is Err(_)
  var bindings: Map[Str] = {}
  for binding in items(content, ["card","legacy","binding_values"]) {
    let value = first_text(binding, [["value","string_value"], ["value","scribe_value","description"]])
    if let key = text(binding, ["key"]) {
      if key == "" { continue }
      bindings = if value != null { {...bindings, [key]: value} } else { bindings.remove(key) }
    }
  }
  {
    type: text(source, ["name"]),
    url: first_text(bindings, [["card_url"], ["url"]]),
    title: text(bindings, ["title"]),
    description: text(bindings, ["description"]),
    bindings,
  }
}

## JSON numbers, including fractional counts retained by the archive SDK.
export pure metric(content: Any, key: Str, fallback: Any = null) -> Any {
  let value = json.get(content, ["legacy", key], null)
  if value.require(Int) is Ok(_) or value.require(Float) is Ok(_) { value } else { fallback }
}

pure author(user: Any) -> Any {
  {
    user_id: first_text(user, [["rest_id"], ["legacy","id_str"]]),
    screen_name: first_text(user, [["core","screen_name"], ["legacy","screen_name"]]),
    name: first_text(user, [["core","name"], ["legacy","name"]]),
    profile_image_url: first_text(user, [["avatar","image_url"], ["legacy","profile_image_url_https"]]),
    verified: json.get(user, ["is_blue_verified"], null) == true or json.get(user, ["legacy","verified"], null) == true,
    followers_count: metric(user, "followers_count", 0),
  }
}

## The unwrapped post may store its repost source under legacy or at the top level.
export pure reposted_result(tweet: Any) -> Any {
  first(tweet, [["legacy","retweeted_status_result","result"], ["retweeted_status_result","result"]])
}

pure post_id(result: Any) -> Str? { first_text(result, [["rest_id"], ["legacy","id_str"]]) }

pure author_id(result: Any) -> Str? {
  first_text(unwrap(result), [["core","user_results","result","rest_id"], ["legacy","user_id_str"]])
}

## Read one X tweet result. A result without usable data becomes an unavailable post.
export pure normalize(result: Any, at: Str, fallback = "", sort_index: Str? = null) -> Post? {
  if result.require(Map[Any]) is Err(_) {
    return if fallback == "" { null } else { unavailable(fallback, sort_index, "No tweet data returned", at) }
  }
  let tweet = unwrap(result)
  return unavailable(text(result, ["rest_id"]) ?? fallback, sort_index, "No tweet data returned", at) if tweet == null
  if tombstone(tweet) {
    let id = text(tweet, ["rest_id"]) ?? fallback
    let reason = text(tweet, ["tombstone","text","text"]) ?? "Tweet unavailable"
    return if id == "" { null } else { unavailable(id, sort_index, reason, at) }
  }
  let id = post_id(tweet) ?? fallback
  return null if id == ""
  let reposted = reposted_result(tweet)
  let target = post_id(reposted) ?? ""
  let original = unwrap(reposted)
  if reposted != null and (original == null or tombstone(original)) {
    var post = unavailable(id, sort_index, "Reposted post is unavailable.", at)
    if target != "" { post["repost_of"] = target }
    return post
  }
  let content = if original == null { tweet } else { original }
  let both = {content, tweet}
  let quoted = json.get(content, ["quoted_status_result","result"], null)
  var quoted_tweet: Any = null
  if quoted != null {
    let actual = unwrap(quoted)
    let inner = if actual == null or tombstone(actual) { null } else { normalize(actual, at) }
    quoted_tweet = if inner == null { {status: "unavailable"} } else { inner }
  }
  let raw_views = first_text(both, [["content","views","count"], ["tweet","views","count"]]) ?? ""
  let prefix = rx"^\s*([+-]?[0-9]+)".captures(raw_views)
  let views = if prefix.len() > 1 { prefix[1].parse_int() ?? 0 } else { 0 }
  var post: Post = {
    tweet_id: id,
    sort_index,
    status: "available",
    created_at: text(content, ["legacy","created_at"]),
    full_text: first_text(content, [["note_tweet","note_tweet_results","result","text"], ["legacy","full_text"]]) ?? "",
    lang: text(content, ["legacy","lang"]),
    source: first_text(both, [["content","source"], ["tweet","source"]]),
    conversation_id: text(content, ["legacy","conversation_id_str"]),
    in_reply_to_tweet_id: text(content, ["legacy","in_reply_to_status_id_str"]),
    in_reply_to_user_id: text(content, ["legacy","in_reply_to_user_id_str"]),
    author: author(json.get(content, ["core","user_results","result"], null)),
    metrics: {
      likes: metric(content, "favorite_count"),
      retweets: metric(content, "retweet_count"),
      replies: metric(content, "reply_count"),
      bookmarks: metric(content, "bookmark_count"),
      views: if views == 0 { null } else { views },
    },
    entities: entities(content),
    media: attachments(content),
    quoted_tweet,
    card: card(content, tweet),
    folder_ids: [],
    observed_at: at,
    first_seen_at: at,
  }
  if original != null {
    if target != "" { post["repost_of"] = target }
    let by = author(json.get(tweet, ["core","user_results","result"], null))
    post["reposted_by"] = {user_id: text(by, ["user_id"]), screen_name: text(by, ["screen_name"]), name: text(by, ["name"])}
  }
  post
}

pure saved(result: Any, at: Str, fallback: Str, sort_index: Str?) -> Result[Saved?, Error] {
  let post = normalize(result, at, fallback, sort_index)
  return null if post == null
  let id = text(post, ["tweet_id"]) ?? ""
  # Ids become file names and page addresses.
  fail "X sent an invalid post id" unless rx"^[0-9]{1,20}$".matches(id)
  let raw = if result == null { null } else { json.encode(result)? }
  Saved(id:, post:, raw:)
}

# Quotes and reposts can embed another post by the same account in full.
pure embedded(result: Any, user: Str, at: Str) -> Result[List[Saved], Error] {
  let tweet = unwrap(result)
  let original = unwrap(reposted_result(tweet))
  let found: List[Saved] = collect {
    for candidate in [
      original,
      unwrap(first(tweet, [["quoted_status_result", "result"]])),
      unwrap(first(original, [["quoted_status_result", "result"]])),
    ] {
      if candidate != null and ! tombstone(candidate) and author_id(candidate) == user {
        if let post = saved(candidate, at, "", null)? { yield post }
      }
    }
  }
  found
}

## Posts by this account that these saved posts carry inside quotes and reposts.
export pure nested(rows: List[Saved], user: Str, at: Str) -> Result[List[Saved], Error] {
  let found: List[Saved] = collect {
    for row in rows {
      yield @embedded(json.decode(row.raw)?, user, at)? when row.raw != null
    }
  }
  found
}

pure module_id(entry: Str) -> Str { entry.split("-tweet-")[-1] }

## Decode timeline instructions. Fails on any shape that could hide posts.
export pure page(instructions: Any, user: Str, at: Str) -> Result[Page, Error] {
  guard let listed = instructions.require(List[Any]) else { fail "timeline instructions are missing" }
  var out = Page(own: [], strangers: [], next: null, ended: false)
  for instruction in listed {
    let kind = text(instruction, ["type"]) ?? text(instruction, ["__typename"]) ?? "unknown"
    var entries: List[Any] = []
    if kind == "TimelineAddEntries" {
      guard let added = json.get(instruction, ["entries"], null).require(List[Any]) else { fail "timeline instruction has no entries" }
      entries = added
    } else if kind == "TimelineReplaceEntry" or kind == "TimelinePinEntry" {
      entries = [json.get(instruction, ["entry"], null)]
    } else if kind == "TimelineAddToModule" {
      entries = [{entryId: "profile-conversation-added", content: {items: json.get(instruction, ["moduleItems"], null)}}]
    } else if kind == "TimelineTerminateTimeline" {
      if (text(instruction, ["direction"]) ?? "Bottom") == "Bottom" { out.ended = true }
    } else if kind not in ["TimelineClearCache", "TimelineShowAlert"] {
      fail f"unsupported timeline instruction {kind}"
    }
    for entry in entries {
      guard let id = first_text(entry, [["entryId"], ["entry_id"]]) else { fail "timeline entry has no entryId" }
      let order = first_text(entry, [["sortIndex"], ["sort_index"]])
      var rows: List[Any] = []
      if id.starts_with("tweet-") {
        guard let content = json.get(entry, ["content","itemContent"], null).require(Map[Any]) else { fail f"{id} has no content" }
        rows = [{id: id[6..], result: json.get(content, ["tweet_results","result"], null), alone: true}]
      } else if id.starts_with("profile-conversation-") {
        for item in items(entry, ["content","items"]) {
          let content = json.get(item, ["item","itemContent"], null)
          let result = json.get(content, ["tweet_results","result"], null)
          continue if unwrap(result) == null or tombstone(unwrap(result))
          fail f"{id} carries a post without an author" if author_id(result) == null
          rows += [{id: module_id(text(item, ["entryId"]) ?? ""), result, alone: false}]
        }
      } else if id.starts_with("cursor-bottom-") {
        guard let cursor = json.get(entry, ["content","value"], null).require(Str) else { fail f"{id} has no value" }
        out.next = cursor
      }
      for row in rows {
        let result = json.get(row, ["result"], null)
        guard let post = saved(result, at, text(row, ["id"]) ?? "", order)? else { fail f"{id} is not a post" }
        let by = author_id(result)
        if by == null or by == user { out.own += [post] } else { out.strangers += [post] }
      }
    }
  }
  if out.ended { out.next = null }
  out
}

## Timeline instructions of a profile feed, search or conversation response.
export pure instructions(body: Any) -> Any {
  first(body, [
    ["data","user","result","timeline","timeline","instructions"],
    ["data","user","result","timeline_v2","timeline","instructions"],
    ["data","user_result_by_screen_name","result","profile_user_originals_timeline","timeline","instructions"],
    ["data","user_result_by_screen_name","result","profile_user_replies_timeline","timeline","instructions"],
    ["data","user_result_by_screen_name","result","profile_user_reposts_timeline","timeline","instructions"],
    ["data","search_by_raw_query","search_timeline","timeline","instructions"],
    ["data","threaded_conversation_with_injections_v2","instructions"],
  ])
}

pure tweets(value: Any) -> List[Any] {
  let found: List[Any] = collect {
    if let Ok(list) = value.require(List[Any]) {
      for entry in list { yield @tweets(entry) }
    } else if let Ok(fields) = value.require(Map[Any]) {
      for {key, value: child} in fields {
        if key == "tweet_results" {
          let result = json.get(child, ["result"], null)
          yield result when post_id(unwrap(result)) != null
        } else { yield @tweets(child) }
      }
    }
  }
  found
}

## What a conversation response says about one post.
export type Thread = {own: List[Saved], ancestors: List[Saved], found: Bool, unavailable: Bool}

## Find a post and its ancestors. own also keeps this account's other replies.
export pure thread(body: Any, id: Str, user: Str, at: Str) -> Result[Thread, Error] {
  let listed = instructions(body)
  var out = Thread(own: [], ancestors: [], found: false, unavailable: false)
  var others: Map[Saved] = {}
  var parents: Map[Str] = {}
  for result in tweets(listed) {
    if let post = saved(result, at, "", null)? {
      continue if json.get(post.post, ["status"], "") != "available"
      parents[post.id] = text(post.post, ["in_reply_to_tweet_id"]) ?? ""
      if author_id(result) == user { out.own += [post] } else { others[post.id] = post }
    }
  }
  if id in parents {
    out.found = true
    var current = id
    var seen: Set[Str] = set.empty()
    while current in parents and current not in seen {
      seen = seen.add(current)
      if current in others { out.ancestors += [others[current]] }
      current = parents[current]
    }
    return out
  }
  for instruction in items(listed, []) {
    for entry in items(instruction, ["entries"]) {
      if text(entry, ["entryId"]) == f"tweet-{id}" {
        let content = json.get(entry, ["content","itemContent"], null)
        let result = unwrap(json.get(content, ["tweet_results","result"], null))
        out.unavailable = result == null or tombstone(result)
      }
    }
  }
  out
}

## Account facts from a UserByScreenName response.
export pure profile(body: Any) -> Map[Any]? {
  let user = json.get(body, ["data","user","result"], null)
  let name = first_text(user, [["core","screen_name"], ["legacy","screen_name"]])
  let id = first_text(user, [["rest_id"], ["legacy","id_str"]])
  return null if name == null or id == null or !rx"^[0-9]+$".matches(id)
  let posts = [count(user, ["tweet_counts","tweets"]) ?? 0, count(user, ["legacy","statuses_count"]) ?? 0] |> where . > 0
  let followers = count(user, ["relationship_counts","followers"]) ?? 0
  let facts = author(user)
  var out: Map[Any] = {
    user_id: id,
    screen_name: name,
    name: text(facts, ["name"]),
    profile_image_url: text(facts, ["profile_image_url"]),
    description: first_text(user, [["profile_bio","description"], ["legacy","description"]]),
    followers_count: if followers > 0 { followers } else { count(user, ["legacy","followers_count"]) ?? 0 },
    verified: json.get(facts, ["verified"], false),
  }
  if ! posts.is_empty() { out["posts_count"] = posts[0] }
  if let created = first_text(user, [["core","created_at"], ["legacy","created_at"]]) { out["created_at"] = created }
  if let banner = first_text(user, [["banner","image_url"], ["legacy","profile_banner_url"]]) { out["banner_url"] = banner }
  out
}

## Why this browser account cannot read a profile, or null when it can.
export pure closed(body: Any) -> Str? {
  let user = json.get(body, ["data","user","result"], null)
  let ties = json.get(user, ["relationship_perspectives"], null)
  return "has blocked this X account" if json.get(ties, ["blocked_by"], null) == true
  if json.get(user, ["privacy","protected"], null) == true and json.get(ties, ["following"], null) != true {
    return "is protected, and this X account does not follow it"
  }
  null
}

pure filled(value: Any) -> Bool {
  return false if value == null or value == false or value == "" or value == 0
  if let Ok(list) = value.require(List[Any]) { return ! list.is_empty() }
  if let Ok(fields) = value.require(Map[Any]) { return fields.values() |> any { filled(.) } }
  true
}

const OBSERVED = ["status", "sort_index", "folder_ids", "observed_at", "first_seen_at"]

## Read a stored post again from its X payload, keeping facts the payload lacks.
export pure rederive(post: Post, raw: Any, retain_first_seen = true) -> Post {
  return post if raw == null or json.get(post, ["status"], "") != "available"
  let id = text(post, ["tweet_id"]) ?? ""
  let derived = normalize(raw, text(post, ["observed_at"]) ?? "", id, text(post, ["sort_index"]))
  return post if derived == null
  return post if json.get(derived, ["status"], "") != "available" or text(derived, ["tweet_id"]) != id
  var view = post
  for {key, value} in derived {
    if (key not in OBSERVED or (key == "first_seen_at" and !retain_first_seen)) and filled(value) { view[key] = value }
  }
  view
}

pure merged_metrics(old: Any, incoming: Any) -> Any {
  guard let next = incoming.require(Map[Any]) else { return old }
  var out: Map[Any] = old.require(Map[Any]) ?? {}
  for {key, value} in next { if value != null { out[key] = value } }
  out
}

## Combine observations of one post. Unavailability never replaces saved content.
export pure merge(old: Saved?, incoming: Saved) -> Saved {
  return incoming if old == null
  let before: Post = old.post
  let after = incoming.post
  let had = json.get(before, ["status"], "") == "available"
  let has = json.get(after, ["status"], "") == "available"
  let keep = had and !has
  var out = before
  if !keep {
    for {key, value} in after { out[key] = value }
  }
  if had and has {
    for key in ["full_text", "media", "quoted_tweet", "card"] {
      if !filled(json.get(after, [key], null)) and key in before { out[key] = before[key] }
    }
    if json.get(before, ["metrics"], null) != null {
      out["metrics"] = merged_metrics(before["metrics"], json.get(after, ["metrics"], null))
    }
  }
  out["sort_index"] = first_text({after, before}, [["after","sort_index"], ["before","sort_index"]])
  out["status"] = if had or has { "available" } else { "unavailable" }
  if had or has { out = out.remove("unavailable_reason") }
  let folders = items(before, ["folder_ids"]) + items(after, ["folder_ids"])
  out["folder_ids"] = folders |> unique-by .
  out["observed_at"] = json.get(after, ["observed_at"], null)
  out["first_seen_at"] = json.get(before, ["first_seen_at"], json.get(after, ["first_seen_at"], null))
  let raw = if old.raw != null and (keep or incoming.raw == null) { old.raw } else { incoming.raw }
  Saved(id: incoming.id, post: out, raw:)
}
