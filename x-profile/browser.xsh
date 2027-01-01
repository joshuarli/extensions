##! X requests through one Shadowdriver tab. Credentials stay in the tab.

use control
use model

## An open tab signed in as viewer.
export type Tab = {run_: control.Run, handle: ProcessHandle, viewer: Str}
## A decoded GraphQL response and what is left of its rate limit.
export type Reply = {body: Any, at: Str, remaining: Int?, reset: Int?}
## A response the page asked for, with the variables it sent.
export type Observed = {variables: Any, reply: Result[Reply, Error]}
type Raw = {status: Int, at: Str, body: Str, detail: Str?, remaining: Str?, reset: Str?, retry: Str?, viewer: Str?}
type Captured = {url: Str, status: Int, body: Str, headers: Map[Str]}

const PATHS = ["/UserByScreenName", "/UserOriginalsTimeline", "/UserRepliesTimeline", "/UserRepostsTimeline", "/TweetDetail", "/SearchTimeline"]
const LIMITS = ["x-rate-limit-remaining", "x-rate-limit-reset", "retry-after"]
const LINE = 40 * 1024 * 1024
const ATTEMPTS = 10
const VIEWER = r"(document.cookie.match(/(?:^|; )twid=u%3D(\d+)/) ?? [])[1] ?? null"
const CHECKED = "() => ({viewer: VIEWER, challenged: [...document.scripts].some(script => script.text.includes('_cf_chl_opt'))})"
const CHALLENGE = "X is checking that this browser is not a bot. Open https://x.com in it, complete the check, wait a while, and run again. Saved data is kept."
const REQUEST = r"""
async ({url, headers}) => {
  const {operation, variables, viewer} = INPUT
  const at = () => new Date().toISOString()
  const signedIn = () => VIEWER
  const failed = (detail) => ({status: 0, at: at(), body: "", detail, remaining: null, reset: null, retry: null, viewer: signedIn()})
  if (signedIn() !== viewer) return failed("account")
  const target = new URL(url)
  if (!["https://x.com", "https://api.x.com"].includes(target.origin) ||
      !target.pathname.includes("/graphql/") ||
      !target.pathname.endsWith("/" + operation)) return failed("unexpected request URL")
  const {cursor, ...observed} = JSON.parse(target.searchParams.get("variables"))
  target.searchParams.set("variables", JSON.stringify({...observed, ...variables}))
  headers["x-csrf-token"] = (document.cookie.match(/(?:^|; )ct0=([^;]+)/) ?? [])[1] ?? headers["x-csrf-token"]
  headers["x-twitter-active-user"] = "yes"
  headers["x-twitter-auth-type"] = "OAuth2Session"
  headers["x-twitter-client-language"] = "en"
  try {
    const res = await fetch(target, {headers, credentials: "include", mode: "cors", redirect: "error", signal: AbortSignal.timeout(30000)})
    const body = await res.text()
    const header = (name) => res.headers.get(name)
    return {status: res.status, at: at(), body, detail: null, remaining: header("x-rate-limit-remaining"),
      reset: header("x-rate-limit-reset"), retry: header("retry-after"), viewer: signedIn()}
  } catch (error) { return failed(String(error)) }
}"""

pure rejected(message: Str, passing: Bool) -> Error { control.RunError.Rejected(message:, passing:) }

# One command and its reply. Ctrl-C ends the wait; the command then dies with the tab.
proc call(run_: control.Run, handle: ProcessHandle, command: Map[Any], limit_ms: Int) -> Result[Any, Error] {
  var sending = command
  sending["timeout_ms"] = limit_ms
  let line = bytes.from_text(json.encode(sending)? + "\n")
  var sent = 0
  while sent < line.len() {
    match handle.write_stdin(line.slice(sent), timeout: 5s) {
      Ok(count) => sent += count
      Err(e) => return Err(control.RunError.Network(f"The browser driver stopped: {e.message}"))
    }
  }
  let deadline = time.now() + limit_ms + 10000
  while true {
    control.check(run_)
    match handle.read_stdout_line(LINE, timeout: 250ms) {
      Ok(found) => {
        return Err(control.RunError.Network("The browser driver closed.")) if found == null
        let reply = json.decode(found as Str)?
        return json.get(reply, ["value"], null) if json.get(reply, ["ok"], false) == true
        let detail = f"The browser failed: {model.text(reply, ["error"]) ?? "unknown"}"
        return Err(if json.get(reply, ["timed_out"], false) == true { control.RunError.Silent(detail) } else { control.RunError.Network(detail) })
      }
      Err(ProcessError.Timeout {..}) => return Err(control.RunError.Network("The browser did not answer.")) if time.now() > deadline
      Err(e) => return Err(control.RunError.Network(f"The browser driver failed: {e.message}"))
    }
  }
}

## Close the tab. The driver closes it when its input ends, and is stopped if it does not.
export proc close(tab: Tab) -> Result[Unit, Error] {
  tab.handle.close_stdin()
  while true {
    if let Ok(found) = tab.handle.read_stdout(65536, timeout: 5s) {
      break when found == null
    } else {
      break
    }
  }
  tab.handle.cancel()
}

proc signed_in(tab: Tab) -> Result[Str, Error] {
  let page = call(tab.run_, tab.handle, {op: "evaluate", function: CHECKED.replace("VIEWER", with: VIEWER)}, 10000)?
  return Err(control.RunError.Account(CHALLENGE)) if json.get(page, ["challenged"])? == true
  guard let viewer = json.get(page, ["viewer"])?.require(Str) else {
    return Err(control.RunError.Account("This browser is not signed in to X. Sign in at https://x.com and try again."))
  }
  if tab.viewer != "" and viewer != tab.viewer {
    return Err(control.RunError.Account("The X account changed during the run. Saved data is kept."))
  }
  viewer
}

## Open an X page. Later requests reuse what that page sends to X.
export proc visit(tab: Tab, place: Str) -> Result[Unit, Error] {
  let command: Map[Any] = {op: "navigate", url: "https://x.com/" + place, paths: PATHS, headers: ["authorization", "x-csrf-token"]}
  let _ = call(tab.run_, tab.handle, command, 45000)?
  let _ = signed_in(tab)?
  Ok(())
}

## Attach to a browser and open an X page in a hidden tab.
export proc open(run_: control.Run, driver: Path, control_url: Str, place: Str) -> Result[Tab, Error] {
  let handle = process.spawn_duplex(process.command_argv(driver, [driver, "-", "https://x.com", "https://api.x.com"]), 48h)?
  let _ = handle.write_stdin(bytes.from_text(control_url + "\n"), timeout: 5s)?
  let deadline = time.now() + 30000
  while true {
    control.check(run_)
    match handle.read_stdout_line(LINE, timeout: 250ms) {
      Ok(found) => {
        break when found != null
        let detail = (handle.read_stderr(2000)? ?? b"no message").utf8()?.trim()
        return Err(control.RunError.Network(f"Could not open a browser tab: {detail}"))
      }
      Err(e) => return Err(control.RunError.Network(f"The browser driver did not start: {e.message}")) if time.now() > deadline
    }
  }
  let tab = Tab(run_:, handle:, viewer: "")
  visit(tab, place)
  let viewer = signed_in(tab)?
  Tab(run_:, handle:, viewer:)
}

pure whole(value: Str?) -> Int? {
  return null if value == null
  if let Ok(number) = value.parse_int() {
    number
  } else {
    null
  }
}

proc quota_wait(retry_after: Str?, reset: Str?) -> Int {
  let seconds = whole(retry_after)
  if seconds != null { return seconds * 1000 when seconds >= 0 }
  if let renewal = whole(reset) {
    let left = renewal * 1000 - time.now()
    return left + 2000 when left >= 0 and left <= 3600000
  }
  0
}

pure messages(body: Any) -> Str {
  let found = [model.text(entry, ["message"]) ?? "" for entry in model.items(body, ["errors"])] |> where . != ""
  let joined = found.join("; ")
  if joined.count_chars() > 500 { joined[..500] } else { joined }
}

proc accept(raw: Raw) -> Result[Reply, Error] {
  return Err(control.RunError.Network(f"X request failed: {raw.detail ?? ""}")) if raw.status == 0
  return Err(control.RunError.Quota(message: "X rate limit reached (HTTP 429).", wait_ms: quota_wait(raw.retry, raw.reset)?)) if raw.status == 429
  return Err(control.RunError.Account(CHALLENGE)) if "_cf_chl_opt" in raw.body
  return Err(control.RunError.Account(f"X rejected the session (HTTP {raw.status}).")) if raw.status in [401, 403]
  let decoded = json.decode(raw.body)
  if raw.status in [400, 404, 422] {
    let detail = messages(decoded ?? null)
    return Err(rejected(f"X rejected the request (HTTP {raw.status}){if detail == "" { "" } else { ": " + detail }}.", false))
  }
  return Err(control.RunError.Network(f"X returned HTTP {raw.status}.")) if raw.status != 200
  guard let body = decoded else { return Err(control.RunError.Malformed("X returned invalid JSON.")) }
  return Err(control.RunError.Malformed("X returned an unexpected response.")) if body.require(Map[Any]) is Err(_)
  let errors = model.items(body, ["errors"])
  if ! errors.is_empty() {
    if errors |> any { model.count(., ["code"]) == 88 } {
      return Err(control.RunError.Quota(message: "X GraphQL rate limit reached.", wait_ms: quota_wait(raw.retry, raw.reset)?))
    }
    let detail = messages(body)
    return Err(rejected(f"X GraphQL returned an error: {if detail == "" { "no message" } else { detail }}", true))
  }
  Reply(body:, at: raw.at, remaining: whole(raw.remaining), reset: whole(raw.reset))
}

## One signed GraphQL request replaying a page request.
export proc request(tab: Tab, operation: Str, variables: Map[Any]) -> Result[Reply, Error] {
  let input = json.encode({operation, variables, viewer: tab.viewer})?
  let function = REQUEST.replace("VIEWER", with: VIEWER).replace("INPUT", with: input)
  let raw = call(tab.run_, tab.handle, {op: "evaluate", path: "/" + operation, function}, 60000)?.require(Raw)?
  return Err(control.RunError.Account("The X account changed or signed out. The response was discarded.")) if raw.viewer != tab.viewer
  accept(raw)?
}

## Repeat a GraphQL request from an open page until X answers it or refuses it for good.
export proc graphql(tab: Tab, place: Str, operation: Str, variables: Map[Any]) -> Result[Reply, Error] {
  var limits = 0
  var rejections = 0
  var renewed = false
  var silent = 0
  for attempt in range(ATTEMPTS) {
    var wait_ms = 2500
    for _ in range(attempt + 1) { wait_ms *= 2 }
    var cause = ""
    match request(tab, operation, variables) {
      Ok(reply) => return reply
      Err(e) => {
        return Err(e) if attempt + 1 == ATTEMPTS
        match e {
          control.RunError.Quota {wait_ms: asked, ..} => {
            limits += 1
            return Err(e) if limits == ATTEMPTS
            let bounded = if wait_ms > 900000 { 900000 } else if wait_ms < 60000 { 60000 } else { wait_ms }
            wait_ms = if asked > bounded { asked } else { bounded }
            cause = "rate_limit"
          }
          control.RunError.Rejected {passing: true, ..} => {
            rejections += 1
            return Err(e) if rejections == 6
            wait_ms = if wait_ms > 900000 { 900000 } else if wait_ms < 60000 { 60000 } else { wait_ms }
            cause = "query"
          }
          control.RunError.Rejected {..} | control.RunError.Account {..} => {
            # A long run can outlive the page's request credentials.
            return Err(e) if renewed
            renewed = true
            wait_ms = 2500
            cause = "rejection"
          }
          control.RunError.Network {..} => cause = "network"
          control.RunError.Silent {..} => {
            silent += 1
            return Err(control.RunError.Network(f"The page at https://x.com/{place} never asked X for {operation}.")) if silent == 3
            cause = "network"
          }
          else => return Err(e)
        }
        control.note(tab.run_, e.message)
        let line = f"X request paused after {cause}; retrying in {(wait_ms + 999) / 1000}s."
        control.note(tab.run_, line)
        eprint $line
        io.flush_stderr()
      }
    }
    control.pause(tab.run_, wait_ms)
    if cause != "rate_limit" and cause != "query" {
      match visit(tab, place) {
        Ok(_) => { let _ = scroll(tab) }
        Err(e) => {
          match e {
            control.RunError.Network {..} | control.RunError.Silent {..} => control.note(tab.run_, e.message)
            else => return Err(e)
          }
        }
      }
    }
  }
  Err(control.RunError.Network("Request retries exhausted."))
}

## Wait between requests, longer when the rate limit is spent.
export proc rest(tab: Tab, reply: Reply, ms: Int) -> Result[Unit, Error] {
  var wait_ms = ms + (random.bytes(1)?.byte_at(0) ?? 0) * ms / 512
  if let left = reply.remaining {
    if let reset = reply.reset {
      let renewal = reset * 1000 - time.now() + 2000
      if left <= 1 and renewal > wait_ms and renewal <= 3602000 {
        control.say(tab.run_, "waiting", f"X rate limit used up; continuing in {renewal / 1000}s.")
        wait_ms = renewal
      }
    }
  }
  control.pause(tab.run_, wait_ms)
}

## The next response that the page itself requested, or null when none comes.
export proc captured(tab: Tab, operation: Str, limit_ms: Int) -> Result[Observed?, Error] {
  match call(tab.run_, tab.handle, {op: "response", path: "/" + operation, headers: LIMITS}, limit_ms) {
    Ok(found) => {
      let _ = signed_in(tab)?
      let response = found.require(Captured)?
      let query = rx"[?&]variables=([^&]*)".captures(response.url)
      let variables = if query.len() > 1 { json.decode(query[1].percent_decode()?)? } else { null }
      let reply = accept(Raw(
        status: response.status, at: control.now()?, body: response.body, detail: null, viewer: tab.viewer,
        remaining: model.text(response.headers, [LIMITS[0]]), reset: model.text(response.headers, [LIMITS[1]]), retry: model.text(response.headers, [LIMITS[2]]),
      ))
      Observed(variables:, reply:)
    }
    Err(control.RunError.Stopped {message}) => Err(control.RunError.Stopped(message))
    Err(e) => {
      let _ = signed_in(tab)?
      if e is control.RunError.Silent { null } else { Err(e) }
    }
  }
}

## Run a script in the open page and return its decoded value.
export proc evaluate(tab: Tab, function: Str, limit_ms: Int) -> Result[Any, Error] {
  call(tab.run_, tab.handle, {op: "evaluate", function}, limit_ms)
}

## Resolve a profile from the rendered page when X no longer fetches the lookup.
export proc profile_facts(tab: Tab, name: Str) -> Result[Map[Any]?, Error] {
  let script = """() => {
    const link = [...document.querySelectorAll("a")].find(a => (a.getAttribute("href") || "").includes("user_id="))
    const userId = link ? (link.getAttribute("href").match(/user_id=(\\d+)/) || [])[1] || null : null
    const title = document.title.replace(/^\\(\\d+\\)\\s*/, "").replace(/ \\(@[^)]*\\) on X$/, "").replace(/ \\(@[^)]*\\) \\/ X$/, "")
    return {user_id: userId, screen_name: null, name: title || null}
  }"""
  let value = evaluate(tab, script, 10000)?
  let found = value.require(Map[Any]) ?? null
  if found == null { return null }
  let user_id = json.get(found, ["user_id"], null).require(Str) ?? ""
  if user_id == "" or !rx"^[0-9]+$".matches(user_id) { return null }
  var out: Map[Any] = {user_id: user_id, screen_name: name, name: json.get(found, ["name"], null).require(Str) ?? null}
  out
}


## Scroll to the end of the page so X loads more.
export proc scroll(tab: Tab) -> Result[Unit, Error] {
  let function = "async () => { scrollTo(0, document.documentElement.scrollHeight - innerHeight * 3); await new Promise(done => setTimeout(done, 200)); scrollTo(0, document.documentElement.scrollHeight) }"
  let _ = call(tab.run_, tab.handle, {op: "evaluate", function}, 10000)?
  Ok(())
}
