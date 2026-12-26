use profile

error BrowserError = Unavailable | Http(message: Str, status: Int) | Quota | InvalidParent

enum Position { After(Str), Parent(Str) }

type Request = {url: Str, headers: Map[Str], status: Int?}
type Reply = {status: Int, remaining: Str?, reset: Str?, body: Str}

proc fetch(dir: Path, session: Str, request: Request, position: Position) -> Result[Reply] {
  let h = request.headers
  var variables: Map[Str] = {}
  match position {
    After(cursor) => { if cursor != "" { variables["cursor"] = cursor } }
    Parent(id) => variables["focalTweetId"] = id
  }
  let input = json.encode({
    url: request.url, variables,
    headers: {
      authorization: h["authorization"],
      "x-csrf-token": h["x-csrf-token"],
      "x-twitter-active-user": "yes",
      "x-twitter-auth-type": "OAuth2Session"
    }
  })?
  let script = """
    (async ({url,variables,headers}) => {
      const u = new URL(url)
      if (location.origin !== "https://x.com" || u.origin !== location.origin) throw Error("wrong origin")
      const vars = JSON.parse(u.searchParams.get("variables"))
      Object.assign(vars,variables)
      u.searchParams.set("variables",JSON.stringify(vars))
      const res = await fetch(u,{headers,mode:"same-origin",redirect:"error",signal:AbortSignal.timeout(30000)})
      return {status:res.status,reset:res.headers.get("x-rate-limit-reset"),remaining:res.headers.get("x-rate-limit-remaining"),body:await res.text()}
    })("""
  let command = process.command_argv("agent-browser", ["agent-browser", "--session", session, "eval", "--stdin", "--json"], stdin: bytes.from_text(script + input + ")"), timeout: 40s)
  let browser = fs.lock(dir / "browser.lock")?
  let response = process.capture(command)?
  return Err(BrowserError.Unavailable("browser request failed")) unless response.status.ok
  Ok(json.get(json.decode(response.stdout.utf8()?)?, ["data","result"])?.require(Reply)?)
}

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

proc parents(dir: Path, session: Str, request: Request, limit: Int) -> Result[Unit] {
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
  for tab in profile.FEEDS {
    let feed = profile.operation(tab)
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
    let reply = retry [15s, 60s] on (is Timeout | BrowserError.Unavailable) { fetch(dir, session, request, Parent(key))? }?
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

proc collect(dir: Path, session: Str, operation: Str, request: Request, pages: Int) -> Result[Unit] {
  let checkpoint = dir / f"{operation}.json"
  var head = if checkpoint.exists()? { json.read(checkpoint)?.require(profile.Head)? } else { profile.Head(page: 0, cursor: "", ended: false) }
  var cursors: Map[Bool] = {}
  for index in range(pages) {
    break when head.ended
    cursors[head.cursor] = true
    let reply = retry [15s, 60s] on (is Timeout | BrowserError.Unavailable) { fetch(dir, session, request, After(head.cursor))? }?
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

cli main(dir: Path, session: Str, operation: Str, pages: Int) {
  guard let kind = operation.require(profile.Feed) else { exit 2 }
  exit 2 unless pages > 0
  let lock = fs.lock(dir / f"{operation}.lock", nonblocking: true)?
  let raw = run.text agent-browser --session $session network requests --filter $operation --json
  let requests = json.get(json.decode(raw)?, ["data","requests"])?.require(List[Request])?
  for request in requests {
    let url = request.url
    continue unless request.status == 200 and f"/{operation}?variables=" in url
    continue unless rx"^https://x\.com/i/api/graphql/[A-Za-z0-9_-]+/(User(Originals|Replies|Reposts)Timeline|TweetDetail)\?variables=".matches(url)
    continue unless "authorization" in request.headers and "x-csrf-token" in request.headers
    let variables = json.decode(url.split("?variables=")[1].split("&")[0].percent_decode()?)?
    if kind == .Detail {
      parents(dir, session, request, pages)?
      exit 0
    }
    continue unless json.get(variables, ["userId"], "") == profile.USER and json.get(variables, ["cursor"], "") == ""
    collect(dir, session, operation, request, pages)?
    exit 0
  }
  eprint "Visit the target tab in this browser session first"
  exit 1
}
