use profile

error BrowserError = Unavailable

type Request = {url: Str, headers: Map[Str], status: Int?}
type Reply = {status: Int, remaining: Str?, reset: Str?, body: Str}

proc fetch(dir: Path, session: Str, request: Request, cursor: Str) -> Result[Reply] {
  let h = request.headers
  let input = json.encode({
    url: request.url, cursor,
    headers: {
      authorization: h["authorization"],
      "x-csrf-token": h["x-csrf-token"],
      "x-twitter-active-user": "yes",
      "x-twitter-auth-type": "OAuth2Session"
    }
  })?
  let script = """
    (async ({url,cursor,headers}) => {
      const u = new URL(url)
      if (location.origin !== "https://x.com" || u.origin !== location.origin) throw Error("wrong origin")
      const vars = JSON.parse(u.searchParams.get("variables"))
      if (cursor) vars.cursor = cursor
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

proc collect(dir: Path, session: Str, operation: Str, request: Request, pages: Int) -> Result[Unit] {
  let checkpoint = dir / f"{operation}.json"
  var head = if checkpoint.exists()? { json.read(checkpoint)?.require(profile.Head)? } else { profile.Head(page: 0, cursor: "", ended: false) }
  var cursors: Map[Bool] = {}
  for index in range(pages) {
    break when head.ended
    cursors[head.cursor] = true
    let reply = retry [15s, 60s] on (is Timeout | BrowserError.Unavailable) { fetch(dir, session, request, head.cursor)? }?
    fail f"HTTP {reply.status}" unless reply.status == 200
    let next = profile.advance(head, json.decode(reply.body)?)?
    fail "pagination cycle" if !next.ended and next.cursor in cursors
    let file = dir / f"{operation}-{next.page}.json"
    file.write_atomic(reply.body)
    checkpoint.write_atomic(json.encode(next)?)
    head = next
    print f"{operation} page {head.page} remaining {reply.remaining ?? "unknown"} ended {head.ended}"
    break when head.ended or index + 1 == pages
    if let remaining = reply.remaining {
      guard let quota = remaining.parse_int() else { fail "invalid x-rate-limit-remaining" }
      if quota <= 3 {
        guard let reset = reply.reset else { fail "quota low without reset time" }
        guard let epoch = reset.parse_int() else { fail "invalid x-rate-limit-reset" }
        let seconds = epoch - time.now() / 1000 + 3
        fail "invalid quota reset" unless seconds > 0 and seconds <= 3603
        print f"waiting {seconds}s for quota reset"
        time.sleep(time.seconds(seconds))
      }
    } else {
      fail "missing quota header"
    }
    time.sleep(2s)
  }
  Ok(())
}

cli main(dir: Path, session: Str, operation: Str, pages: Int) {
  exit 2 unless operation.require(profile.Feed) is Ok(_) and pages > 0
  let lock = fs.lock(dir / f"{operation}.lock", nonblocking: true)?
  let raw = run.text agent-browser --session $session network requests --filter $operation --json
  let requests = json.get(json.decode(raw)?, ["data","requests"])?.require(List[Request])?
  for request in requests {
    let url = request.url
    continue unless request.status == 200 and f"/{operation}?variables=" in url
    continue unless rx"^https://x\.com/i/api/graphql/[A-Za-z0-9_-]+/User(Originals|Replies|Reposts)Timeline\?variables=".matches(url)
    continue unless "authorization" in request.headers and "x-csrf-token" in request.headers
    let variables = json.decode(url.split("?variables=")[1].split("&")[0].percent_decode()?)?
    continue unless json.get(variables, ["userId"], "") == profile.USER and json.get(variables, ["cursor"], "") == ""
    collect(dir, session, operation, request, pages)?
    exit 0
  }
  eprint "Visit the target tab in this browser session first"
  exit 1
}
