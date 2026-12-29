##! X requests through one Shadowdriver tab. Credentials stay in the tab.

use interruption
use model

## A failed X request, classified as the TypeScript host classifies it.
export error Failure = Stopped(message: Str) | Auth(message: Str) | RateLimit(message: Str, wait_ms: Int) | Query(message: Str, transient: Bool) | Network(message: Str) | Response(message: Str) | Silent

## An open tab signed in as viewer.
export type Tab = {handle: ProcessHandle, viewer: Str, signals: SqliteDb, hint: Str}
## A decoded GraphQL response and what is left of its rate limit.
export type Reply = {body: Any, at: Str, remaining: Int?, reset: Int?}
type Raw = {status: Int, at: Str, body: Str, detail: Str?, remaining: Str?, reset: Str?, retry: Str?, viewer: Str?}
## One captured GraphQL response.
export type Captured = {url: Str, status: Int, body: Str, headers: Map[Str], request_body: Str?}

const LIMITS = ["x-rate-limit-remaining", "x-rate-limit-reset", "retry-after"]
const LINE = 40 * 1024 * 1024
const ATTEMPTS = 10
const PAGE_DELAY_MS = 2500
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
  if (target.origin !== "https://x.com" || !target.pathname.startsWith("/i/api/graphql/") ||
      !target.pathname.endsWith("/" + operation)) return failed("unexpected request URL")
  const {cursor, ...observed} = JSON.parse(target.searchParams.get("variables"))
  target.searchParams.set("variables", JSON.stringify({...observed, ...variables}))
  headers["x-csrf-token"] = (document.cookie.match(/(?:^|; )ct0=([^;]+)/) ?? [])[1] ?? headers["x-csrf-token"]
  headers["x-twitter-active-user"] = "yes"
  headers["x-twitter-auth-type"] = "OAuth2Session"
  headers["x-twitter-client-language"] = "en"
  try {
    const res = await fetch(target, {headers, mode: "same-origin", redirect: "error", signal: AbortSignal.timeout(30000)})
    const body = await res.text()
    const header = (name) => res.headers.get(name)
    return {status: res.status, at: at(), body, detail: null, remaining: header("x-rate-limit-remaining"),
      reset: header("x-rate-limit-reset"), retry: header("retry-after"), viewer: signedIn()}
  } catch (error) { return failed(String(error)) }
}"""

pure failure(message: Str) -> Error { Failure.Network(message) }

# One command and its reply. Ctrl-C during the wait stops after the current command settles.
proc call(tab: Tab, command: Map[Any], limit_ms: Int) -> Result[Any, Error] {
  var sending = command
  sending["timeout_ms"] = limit_ms
  let line = bytes.from_text(json.encode(sending)? + "\n")
  var sent = 0
  while sent < line.len() {
    match tab.handle.write_stdin(line.slice(sent), timeout: 5s) {
      Ok(count) => sent += count
      Err(e) => return Err(failure(f"The browser driver stopped: {e.message}"))
    }
  }
  let deadline = time.now() + limit_ms + 10000
  while true {
    if let _ = interruption.stopped(tab.signals)? { return Err(Failure.Stopped("Stopped by user.")) }
    match tab.handle.read_stdout_line(LINE, timeout: 250ms) {
      Ok(found) => {
        if found == null { return Err(failure("The browser driver closed.")) }
        let reply = json.decode(found as Str)?
        if json.get(reply, ["ok"], false) == true { return json.get(reply, ["value"], null) }
        let detail = model.text(reply, ["error"]) ?? "unknown"
        return if json.get(reply, ["timed_out"], false) == true { Err(Failure.Silent()) } else { Err(failure(f"The browser failed: {detail}")) }
      }
      Err(ProcessError.Timeout {..}) => {
        if time.now() > deadline { return Err(failure("The browser did not answer.")) }
      }
      Err(e) => return Err(failure(f"The browser driver failed: {e.message}"))
    }
  }
}

## Close the tab. The driver closes it when its input ends, and is stopped if it does not.
export proc close(tab: Tab) -> Result[Unit, Error] {
  let _ = tab.handle.close_stdin()
  while true {
    if let Ok(found) = tab.handle.read_stdout(65536, timeout: 5s) {
      break when found == null
    } else {
      break
    }
  }
  let _ = tab.handle.cancel()
  Ok(())
}

proc signed_in(tab: Tab) -> Result[Str, Error] {
  let page = call(tab, {op: "evaluate", function: CHECKED.replace("VIEWER", with: VIEWER)}, 10000)?
  if json.get(page, ["challenged"])? == true { return Err(Failure.Auth(CHALLENGE)) }
  match json.get(page, ["viewer"])?.require(Str) {
    Ok(viewer) => {
      if tab.viewer != "" and viewer != tab.viewer {
        return Err(Failure.Auth("The X account changed during the run. Saved data is kept."))
      }
      viewer
    }
    Err(_) => Err(Failure.Auth(tab.hint))
  }
}

## Open an X page. Later requests reuse what that page sends to X.
export proc visit(tab: Tab, place: Str, paths: List[Str]) -> Result[Unit, Error] {
  let command: Map[Any] = {op: "navigate", url: "https://x.com/" + place, paths, headers: ["authorization", "x-csrf-token"]}
  let _ = call(tab, command, 45000)?
  let _ = signed_in(tab)?
  Ok(())
}

## Attach to a browser and open an X page in a hidden tab.
export proc open(driver: Path, endpoint: Str, place: Str, paths: List[Str], signals: SqliteDb, hint: Str) -> Result[Tab, Error] {
  let handle = process.spawn_duplex(process.command_argv(driver, [driver, "-", "https://x.com"]), 48h)?
  let _ = handle.write_stdin(bytes.from_text(endpoint + "\n"), timeout: 5s)?
  let greeting = handle.read_stdout_line(1048576, timeout: 30s)?
  if greeting == null { return Err(failure("The browser driver closed while connecting.")) }
  var tab = Tab(handle:, viewer: "", signals:, hint:)
  visit(tab, place, paths)?
  let viewer = signed_in(tab)?
  tab = Tab(handle:, viewer:, signals:, hint:)
  tab
}

pure whole(value: Str?) -> Int? {
  return null if value == null
  if let Ok(number) = value.parse_int() { number } else { null }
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
  let found = [model.text(entry, ["message"]) ?? "" for entry in model.items(body, ["errors"])]
  let joined = [text for text in found if text != ""].join("; ")
  if joined.count_chars() > 500 { joined[..500] } else { joined }
}

proc accept(tab: Tab, raw: Raw) -> Result[Reply, Error] {
  if raw.status == 0 { return Err(failure(f"X request failed: {raw.detail ?? ""}")) }
  if raw.status == 429 { return Err(Failure.RateLimit(message: "X rate limit reached (HTTP 429).", wait_ms: quota_wait(raw.retry, raw.reset)?)) }
  if "_cf_chl_opt" in raw.body { return Err(Failure.Auth(CHALLENGE)) }
  if raw.status in [401, 403] { return Err(Failure.Auth(f"X rejected the session (HTTP {raw.status}). Revisit X and try again.")) }
  let decoded = json.decode(raw.body)
  if raw.status in [400, 404, 422] {
    let detail = messages(decoded ?? null)
    return Err(Failure.Query(message: f"X rejected the captured query (HTTP {raw.status}){if detail == "" { "" } else { ": " + detail }}.", transient: false))
  }
  if raw.status != 200 { return Err(failure(f"X returned HTTP {raw.status}.")) }
  guard let body = decoded else { return Err(Failure.Response("X returned invalid JSON.")) }
  if body.require(Map[Any]) is Err(_) { return Err(Failure.Response("X returned an unexpected response.")) }
  let errors = model.items(body, ["errors"])
  if !errors.is_empty() {
    let rate_limited = errors |> any { model.count(., ["code"]) == 88 }
    let detail = messages(body)
    if rate_limited { return Err(Failure.RateLimit(message: "X GraphQL rate limit reached.", wait_ms: quota_wait(raw.retry, raw.reset)?)) }
    return Err(Failure.Query(message: "X GraphQL returned an error" + (if detail == "" { "; the private API may have changed." } else { ": " + detail }), transient: true))
  }
  if raw.viewer != tab.viewer { return Err(Failure.Auth("X account switched during the request. The response was discarded.")) }
  Reply(body:, at: raw.at, remaining: whole(raw.remaining), reset: whole(raw.reset))
}

## One GraphQL attempt through the page's own captured request.
export proc request_once(tab: Tab, operation: Str, variables: Map[Any]) -> Result[Reply, Error] {
  let input = json.encode({operation, variables, viewer: tab.viewer})?
  let function = REQUEST.replace("VIEWER", with: VIEWER).replace("INPUT", with: input)
  match call(tab, {op: "evaluate", path: "/" + operation, function}, 60000) {
    Ok(found) => accept(tab, found.require(Raw)?)?
    Err(e) => {
      match e {
        Failure.Silent => Err(Failure.Auth("Open X and reload it to capture fresh API credentials."))
        other => Err(other)
      }
    }
  }
}

proc pause(tab: Tab, ms: Int) -> Result[Unit, Error] {
  let end = time.now() + ms
  while true {
    if let _ = interruption.stopped(tab.signals)? { return Err(Failure.Stopped("Stopped by user.")) }
    let left = end - time.now()
    break when left <= 0
    time.sleep(time.millis(if left < 200 { left } else { 200 }))
  }
  Ok(())
}

pure delay_for(attempt: Int) -> Int {
  var wait_ms = PAGE_DELAY_MS
  for _ in range(attempt + 1) { wait_ms *= 2 }
  wait_ms
}

## Repeat a GraphQL request until X answers it or refuses it for good.
export proc graphql(tab: Tab, operation: Str, variables: Map[Any]) -> Result[Reply, Error] {
  var limits = 0
  var queries = 0
  for attempt in range(ATTEMPTS) {
    if let _ = interruption.stopped(tab.signals)? { return Err(Failure.Stopped("Stopped by user.")) }
    match request_once(tab, operation, variables) {
      Ok(reply) => return reply
      Err(e) => {
        match e {
          Failure.RateLimit {message, wait_ms: asked} => {
            limits += 1
            if limits >= 10 or attempt == ATTEMPTS - 1 { return Err(Failure.RateLimit(message:, wait_ms: asked)) }
            let next = delay_for(attempt)
            let bounded = if next > 900000 { 900000 } else if next < 60000 { 60000 } else { next }
            let wait_ms = if asked > bounded { asked } else { bounded }
            eprint f"X request paused after rate_limit; retrying in {(wait_ms + 999) / 1000}s."
            io.flush_stderr()
            pause(tab, wait_ms + (random.bytes(1)?.byte_at(0) ?? 0) * 1000 / 256)?
          }
          Failure.Query {message, transient: true} => {
            queries += 1
            if queries >= 6 or attempt == ATTEMPTS - 1 { return Err(Failure.Query(message:, transient: true)) }
            let next = delay_for(attempt)
            let wait_ms = if next > 900000 { 900000 } else if next < 60000 { 60000 } else { next }
            eprint f"X request paused after query; retrying in {(wait_ms + 999) / 1000}s."
            io.flush_stderr()
            pause(tab, wait_ms + (random.bytes(1)?.byte_at(0) ?? 0) * 1000 / 256)?
          }
          Failure.Network {..} => {
            if attempt == ATTEMPTS - 1 { return Err(Failure.Network("Request retries exhausted.")) }
            let wait_ms = delay_for(attempt)
            eprint f"X request paused after network; retrying in {(wait_ms + 999) / 1000}s."
            io.flush_stderr()
            pause(tab, wait_ms + (random.bytes(1)?.byte_at(0) ?? 0) * 1000 / 256)?
          }
          other => return Err(other)
        }
      }
    }
  }
  Err(failure("Request retries exhausted."))
}

## The query id the open page used for this operation, if it asked.
export proc capture_query_id(tab: Tab, operation: Str) -> Result[Str?, Error] {
  match call(tab, {op: "response", path: "/" + operation, headers: LIMITS}, 3000) {
    Ok(found) => {
      let captured = found.require(Captured)?
      let matched = rx"^https://x\.com/i/api/graphql/([^/]+)/".captures(captured.url)
      if matched.len() > 1 { matched[1] } else { null }
    }
    Err(e) => {
      match e {
        Failure.Silent => null
        other => Err(other)
      }
    }
  }
}

## Whether the open page has asked X for this operation.
export proc has_capture(tab: Tab, operation: Str) -> Result[Bool, Error] {
  match capture_query_id(tab, operation)? {
    null => false
    else => true
  }
}

## Resolve an account id to its handle through the profile redirect.
export proc screen_name(tab: Tab, user_id: Str) -> Result[Str, Error] {
  visit(tab, "i/user/" + user_id, [])?
  for _ in range(30) {
    let href = call(tab, {op: "evaluate", function: "() => location.href"}, 10000)?.require(Str)? ?? ""
    let found = rx"^https://x\.com/([A-Za-z0-9_]+)/?$".captures(href)
    if found.len() > 1 { return found[1] }
    pause(tab, 500)?
  }
  fail "Could not resolve your X handle from https://x.com/i/user/" + user_id + ". Open your profile in Helium once, then retry."
}

## Wait between pages, checking for Ctrl-C.
export proc rest(tab: Tab, ms: Int) -> Result[Unit, Error] {
  pause(tab, ms + (random.bytes(1)?.byte_at(0) ?? 0) * ms / 512)
}

const FOLLOW = r"""
async ({headers}) => {
  const {userId} = INPUT
  const form = new URLSearchParams({
    include_profile_interstitial_type: "1", include_blocking: "1", include_blocked_by: "1",
    include_followed_by: "1", include_want_retweets: "1", include_mute_edge: "1",
    include_can_dm: "1", include_can_media_tag: "1", include_ext_is_blue_verified: "1",
    include_ext_verified_type: "1", include_ext_profile_image_shape: "1", skip_status: "1",
    user_id: userId,
  })
  headers["content-type"] = "application/x-www-form-urlencoded"
  headers["x-csrf-token"] = (document.cookie.match(/(?:^|; )ct0=([^;]+)/) ?? [])[1] ?? headers["x-csrf-token"]
  headers["x-twitter-active-user"] = "yes"
  headers["x-twitter-auth-type"] = "OAuth2Session"
  headers["x-twitter-client-language"] = "en"
  try {
    const res = await fetch("https://x.com/i/api/1.1/friendships/create.json", {
      method: "POST", headers, body: form.toString(), credentials: "include",
      redirect: "error", signal: AbortSignal.timeout(30000),
    })
    return {status: res.status, body: await res.text()}
  } catch (error) { return {status: 0, body: String(error)} }
}"""

## Follow one account through the friendships endpoint using captured page headers.
## One follow endpoint response.
export type FollowRaw = {status: Int, body: Str}

## Follow one account through the friendships endpoint using captured page headers.
export proc follow(tab: Tab, user_id: Str) -> Result[FollowRaw, Error] {
  let input = json.encode({userId: user_id})?
  let script = FOLLOW.replace("INPUT", with: input)
  let raw = call(tab, {op: "evaluate", path: "/UserByScreenName", function: script}, 60000)?
  let status = json.get(raw, ["status"], null).require(Int)?
  let body = json.get(raw, ["body"], null).require(Str)? ?? ""
  FollowRaw(status: status ?? 0, body:)
}

## Scroll the open page so the timeline requests its next page.
export proc scroll(tab: Tab) -> Result[Unit, Error] {
  let _ = call(tab, {op: "evaluate", function: "() => { window.scrollBy(0, 6000); return true }"}, 10000)?
  Ok(())
}

## The next captured response for an operation, when the page has sent one.
export proc next_capture(tab: Tab, operation: Str) -> Result[Captured?, Error] {
  match call(tab, {op: "response", path: "/" + operation, headers: LIMITS, request_body: true}, 3000) {
    Ok(found) => found.require(Captured)
    Err(e) => {
      match e {
        Failure.Silent => null
        other => Err(other)
      }
    }
  }
}

## Evaluate one page function and return its value.
export proc evaluate(tab: Tab, function: Str) -> Result[Any, Error] {
  call(tab, {op: "evaluate", function}, 30000)
}
