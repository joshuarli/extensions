use profile
use browser

error BrowserError = Http(message: Str, status: Int) | Quota | InvalidParent

pure parent_id(post: Any) -> Result[Str?] {
  return Ok(null) unless json.get(post, ["legacy","in_reply_to_user_id_str"], "") == profile.USER
  let raw = json.get(post, ["legacy","in_reply_to_status_id_str"], null)
  return Ok(null) if raw == null
  let id = raw.require(Str)?
  return Err(BrowserError.InvalidParent("invalid parent ID")) unless rx"^[0-9]{1,20}$".matches(id)
  Ok(id)
}

pure parent_ids(post: Any) -> Result[List[Str]] {
  var ids: List[Str] = []
  if let id = parent_id(post)? { ids += [id] }
  let repost = json.get(post, ["legacy","retweeted_status_result","result"], json.get(post, ["retweeted_status_result","result"], null))
  let quote = json.get(post, ["quoted_status_result","result"], null)
  for nested in [repost, quote] {
    if nested != null { ids += parent_ids(json.get(nested, ["tweet"], nested))? }
  }
  Ok(ids)
}

proc parents(dir: Path, tab: ProcessHandle, limit: Int) -> Result[Unit] {
  let folder = dir / "parents"
  folder.mkdir()
  var known: Map[Bool] = {}
  var references: Map[Bool] = {}
  for entry in fs.children(folder)? {
    continue unless entry.kind == "file" and rx"^[0-9]{1,20}\.json$".matches(entry.name)
    let parent = json.read(entry.path)?
    continue if parent == null
    for id in parent_ids(parent)? { references[id] = true }
  }
  for feed_kind in profile.FEEDS {
    let feed = profile.operation(feed_kind)
    let head = json.read(dir / f"{feed}.json")?.require(profile.Head)?
    for index in range(head.page) {
      let body = json.read(dir / f"{feed}-{index + 1}.json")?
      for entry in profile.entries(body)? {
        for tweet in profile.tweets(entry)? {
          if json.get(tweet, ["legacy","user_id_str"])?.require(Str)? == profile.USER {
            known[json.get(tweet, ["rest_id"])?.require(Str)?] = true
          }
          for id in parent_ids(tweet)? { references[id] = true }
        }
      }
    }
  }
  var pending = [key for {key, value} in references if key not in known]
  var attempted = 0
  var index = 0
  while index < pending.len() {
    let key = pending[index]
    index += 1
    let dest = folder / f"{key}.json"
    continue if key in known or dest.exists()?
    break when attempted >= limit
    let reply = browser.fetch(tab, "TweetDetail", {focalTweetId: key})?
    return Err(BrowserError.Http(f"HTTP {reply.status}", status: reply.status)) unless reply.status == 200
    attempted += 1
    let post = profile.focal(json.decode(reply.body)?, key)?
    dest.write_atomic(post ?? "null")
    if post != null {
      for next in parent_ids(json.decode(post)?)? {
        if next not in references and next not in known {
          references[next] = true
          pending += [next]
        }
      }
    }
    print f"{key} recovered {post != null}"
    guard let remaining = reply.remaining else { return Err(BrowserError.Quota("missing quota header")) }
    guard let quota = remaining.parse_int() else { return Err(BrowserError.Quota("invalid x-rate-limit-remaining")) }
    break when quota <= 3
    time.sleep(2s)
  }
  Ok(())
}

proc collect(dir: Path, tab: ProcessHandle, operation: Str, pages: Int) -> Result[Unit] {
  let checkpoint = dir / f"{operation}.json"
  var head = if checkpoint.exists()? { json.read(checkpoint)?.require(profile.Head)? } else { profile.Head(page: 0, cursor: "", ended: false) }
  var cursors: Map[Bool] = {}
  for index in range(pages) {
    break when head.ended
    cursors[head.cursor] = true
    let reply = browser.fetch(tab, operation, if head.cursor == "" { {} } else { {cursor: head.cursor} })?
    return Err(BrowserError.Http(f"HTTP {reply.status}", status: reply.status)) unless reply.status == 200
    let next = profile.advance(head, json.decode(reply.body)?)?
    fail "pagination cycle" if !next.ended and next.cursor in cursors
    let file = dir / f"{operation}-{next.page}.json"
    file.write_atomic(reply.body)
    checkpoint.write_atomic(json.encode(next)?)
    head = next
    print f"{operation} page {head.page} remaining {reply.remaining ?? "unknown"} ended {head.ended}"
    break when head.ended or index + 1 == pages
    if let remaining = reply.remaining {
      guard let quota = remaining.parse_int() else { return Err(BrowserError.Quota("invalid x-rate-limit-remaining")) }
      if quota <= 3 {
        guard let reset = reply.reset else { fail "quota low without reset time" }
        guard let epoch = reset.parse_int() else { fail "invalid x-rate-limit-reset" }
        let seconds = epoch - time.now() / 1000 + 3
        fail "invalid quota reset" unless seconds > 0 and seconds <= 3603
        print f"waiting {seconds}s for quota reset"
        time.sleep(time.seconds(seconds))
      }
    } else {
      return Err(BrowserError.Quota("missing quota header"))
    }
    time.sleep(2s)
  }
  Ok(())
}

cli main(dir: Path, driver: Str, control: Str, operation: Str, pages: Int) {
  guard let kind = operation.require(profile.Feed) else { exit 2 }
  exit 2 unless pages > 0
  let lock = fs.lock(dir / f"{operation}.lock", nonblocking: true)?
  let checkpoint = dir / f"{operation}.json"
  if kind != .Detail and checkpoint.exists()? and json.read(checkpoint)?.require(profile.Head)?.ended { exit 0 }
  let path = match kind {
    profile.Originals => "GeoffreyHuntley"
    profile.Replies => "GeoffreyHuntley/with_replies"
    profile.Reposts => "GeoffreyHuntley/reposts"
    profile.Detail => "GeoffreyHuntley/status/1890689341917155474"
  }
  let tab = browser.open(driver, control, path, operation)?
  let result = if kind == .Detail {
    parents(dir, tab, pages)
  } else {
    collect(dir, tab, operation, pages)
  }
  let status = wait tab?
  result?
  exit 1 unless status.ok
}
