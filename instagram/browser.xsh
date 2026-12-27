##! Instagram browser session through one shadowdriver-tab tab. Credentials stay in the page.

use control
use failures
use fsutil
use model

## An open hidden Instagram tab.
export type Tab = {run_: control.Run, handle: ProcessHandle}
## An admitted signed-in session and its tab.
export type Client = {tab: Tab, account_id: Str}
## A captured profile or tagged query document id and base variables.
export type ProfileSession = Map[Any]
## One decoded feed page.
export type Page = {posts: List[Any], cursor: Str?, has_next: Bool}

const LINE = 40 * 1024 * 1024
const MAX_RETRIES = 3
const RETRY_BASE_MS = 500
const HOME = "https://www.instagram.com/"
const GRAPHQL_PATH = "/api/graphql_capture_marker"
const PROFILE_QUERY_NAME = "PolarisProfilePostsQuery"
const TAGGED_QUERY_NAME = "PolarisProfileTaggedTabContentQuery"
const PROFILE_CONNECTION_KEY = "xdt_api__v1__feed__user_timeline_graphql_connection"
const TAGGED_CONNECTION_KEY = "xdt_api__v1__usertags__user_id__feed_connection"

const SESSION_SCRIPT = r"""
async () => {
  const raw = document.cookie || "";
  const cookies = {};
  for (const part of raw.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 0) cookies[trimmed] = "";
    else cookies[trimmed.slice(0, eq)] = trimmed.slice(eq + 1);
  }
  let accountId = cookies.ds_user_id || null;
  if (!accountId) {
    try {
      const response = await fetch("/api/v1/accounts/current_user/?edit=true", {
        credentials: "include",
        headers: {
          "X-IG-App-ID": "936619743392459",
          "X-ASBD-ID": "359341",
          "X-IG-WWW-Claim": "0",
          "X-Requested-With": "XMLHttpRequest",
          "X-CSRFToken": cookies.csrftoken || ""
        }
      });
      if (response.ok) {
        const payload = await response.json();
        const user = payload && payload.user;
        const id = user && (user.pk !== undefined ? String(user.pk) : (user.id !== undefined ? String(user.id) : null));
        if (id) accountId = id;
      }
    } catch (error) {}
  }
  return {
    accountId: accountId,
    signedIn: Boolean(accountId && cookies.csrftoken),
    challenged: Array.from(document.scripts).some(script => script.text.includes("_cf_chl_opt")),
    url: location.href,
    text: document.body ? document.body.innerText : ""
  };
}
"""

const HOOK_SCRIPT = r"""
() => {
  if (!window.__igCapture) {
    window.__igCapture = [];
    window.__igHookInstalled = true;
    const originalFetch = window.fetch;
    window.fetch = function(input, init) {
      try {
        const url = typeof input === "string" ? input : (input && input.url ? input.url : "");
        const method = (init && init.method) || (input && input.method) || "GET";
        if (String(url).includes("/api/graphql") && String(method).toUpperCase() === "POST") {
          const body = init && typeof init.body === "string" ? init.body : "";
          window.__igCapture.push({url: String(url), body: body, at: Date.now()});
        }
      } catch (error) {}
      return originalFetch.apply(this, arguments);
    };
    const OriginalXHR = window.XMLHttpRequest;
    if (OriginalXHR && OriginalXHR.prototype) {
      const originalOpen = OriginalXHR.prototype.open;
      const originalSend = OriginalXHR.prototype.send;
      OriginalXHR.prototype.open = function(method, url) {
        this.__igUrl = url;
        this.__igMethod = method;
        return originalOpen.apply(this, arguments);
      };
      OriginalXHR.prototype.send = function(body) {
        try {
          if (String(this.__igUrl || "").includes("/api/graphql") && String(this.__igMethod || "").toUpperCase() === "POST") {
            window.__igCapture.push({url: String(this.__igUrl), body: typeof body === "string" ? body : "", at: Date.now()});
          }
        } catch (error) {}
        return originalSend.apply(this, arguments);
      };
    }
  }
  return true;
}
"""

const CHECK_CAPTURE_SCRIPT = r"""
() => {
  const __igCheck = true;
  const list = window.__igCapture || [];
  return list.map(item => ({url: item.url, body: item.body}));
}
"""

const TRIGGER_SCRIPT = r"""
async () => {
  const __igTrigger = true;
  const target = __TARGET__;
  const base = __BASE__;
  window.scrollTo(0, document.documentElement.scrollHeight);
  const switchTab = (wanted) => {
    const links = Array.from(document.querySelectorAll("a[href]"));
    for (const link of links) {
      const href = link.getAttribute("href") || "";
      if (href === wanted || href.endsWith(wanted)) {
        try { link.click(); return true; } catch (error) {}
      }
    }
    return false;
  };
  if (target.endsWith("/tagged/")) {
    switchTab(base);
    await new Promise(done => setTimeout(done, 400));
    switchTab(target);
  } else {
    switchTab(base.replace(/\/$/, "") + "/tagged/");
    await new Promise(done => setTimeout(done, 400));
    switchTab(target);
  }
  await new Promise(done => setTimeout(done, 500));
  window.scrollTo(0, document.documentElement.scrollHeight);
  return true;
}
"""

const FETCH_SCRIPT = r"""
async () => {
  const request = __REQUEST__;
  const headers = {};
  const names = Object.keys(request.headers || {});
  for (const name of names) headers[name] = request.headers[name];
  if (request.auth) {
    const match = document.cookie.match(/(?:^|; )csrftoken=([^;]*)/);
    let present = false;
    for (const name of Object.keys(headers)) if (name.toLowerCase() === "x-csrftoken") present = true;
    if (match && !present) headers["X-CSRFToken"] = match[1];
  }
  try {
    const options = {method: request.method, credentials: "include", headers: headers};
    if (request.body !== null) options.body = request.body;
    const response = await fetch(request.url, options);
    const text = await response.text();
    return {status: response.status, text: text.slice(0, 2000000), retryAfter: response.headers.get("retry-after")};
  } catch (error) {
    return {status: 0, text: String(error).slice(0, 500), retryAfter: null};
  }
}
"""

const QUERY_SCRIPT = r"""
async () => {
  const input = __INPUT__;
  const token = (name) => {
    try {
      const value = require(name);
      return value && typeof value === "object" ? value.token || null : null;
    } catch (error) { return null; }
  };
  const dtsg = token("DTSGInitData");
  const lsd = token("LSD");
  const csrf = (document.cookie.match(/(?:^|; )csrftoken=([^;]*)/) || [])[1] || null;
  if (!dtsg || !lsd || !csrf) return {status: 0, text: null, retryAfter: null};
  const body = new URLSearchParams({
    doc_id: input.docId,
    variables: JSON.stringify(input.variables),
    fb_api_caller_class: "RelayModern",
    fb_api_req_friendly_name: input.friendly,
    server_timestamps: "true",
    fb_dtsg: dtsg,
    lsd: lsd
  });
  try {
    const response = await fetch("/api/graphql", {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-CSRFToken": csrf,
        "X-FB-Friendly-Name": input.friendly,
        "X-FB-LSD": lsd,
        "X-IG-App-ID": "936619743392459",
        "X-ASBD-ID": "359341"
      },
      body: body
    });
    const text = await response.text();
    if (!response.ok) return {status: response.status, text: null, retryAfter: response.headers.get("retry-after")};
    const payload = JSON.parse(text);
    return {
      status: response.status,
      text: JSON.stringify({
        status: response.status,
        data: payload.data || null,
        errors: payload.errors || [],
        errorSummary: payload.errorSummary || null
      }),
      retryAfter: null
    };
  } catch (error) {
    return {status: 0, text: null, retryAfter: null};
  }
}
"""

const POST_SCRIPTS_SCRIPT = r"""
() => Array.from(document.querySelectorAll("script[data-sjs]")).map(script => script.textContent || "")
"""

const SAVED_ANCHOR_SCRIPT = r"""
() => Boolean(document.querySelector('a[href*="/p/"],a[href*="/reel/"]'))
"""

const SAVED_CODES_SCRIPT = r"""
() => Array.from(document.querySelectorAll('a[href*="/p/"],a[href*="/reel/"]')).map(anchor => {
  const match = /\/(?:p|reel)\/([A-Za-z0-9_-]+)/.exec(anchor.getAttribute("href") || "");
  return match ? match[1] : null;
}).filter(code => code !== null)
"""

const SCROLL_SCRIPT = r"""
() => { window.scrollTo(0, document.body.scrollHeight); return true; }
"""
const PAGE_TEXT_SCRIPT = r"""
() => document.body ? (document.body.innerText || "") : ""
"""
const LOCATION_SCRIPT = r"""
() => location.href
"""

proc exchange(run_: control.Run, handle: ProcessHandle, command: Map[Any], limit_ms: Int) -> Result[Map[Any], Error] {
  var sending = command
  sending["timeout_ms"] = limit_ms
  let line = bytes.from_text(json.encode(sending)? + "\n")
  var sent = 0
  while sent < line.len() {
    match handle.write_stdin(line.slice(sent), timeout: 5s) {
      Ok(count) => sent += count
      Err(e) => return Err(failures.Failure.Transport(message: f"The browser driver stopped: {e.message}", operation: "session"))
    }
  }
  let deadline = time.now() + limit_ms + 10000
  while true {
    control.check(run_)?
    match handle.read_stdout_line(LINE, timeout: 250ms) {
      Ok(found) => {
        if found == null {
          return Err(failures.Failure.Transport(message: "The browser driver closed.", operation: "session"))
        }
        let decoded = json.decode(found as Str)?
        let reply = model.object(decoded)
        if json.get(reply, ["ok"], false) == true {
          let out: Map[Any] = {ok: true, value: json.get(reply, ["value"], null), error: "", timed_out: false}
          return out
        }
        let detail = f"The browser failed: {model.as_text(json.get(reply, ["error"], null)) ?? "unknown"}"
        let timed_out = json.get(reply, ["timed_out"], false) == true
        let out: Map[Any] = {ok: false, value: null, error: detail, timed_out: timed_out}
        return out
      }
      Err(ProcessError.Timeout {..}) => {
        if time.now() > deadline {
          return Err(failures.Failure.Transport(message: "The browser did not answer.", operation: "session"))
        }
      }
      Err(e) => return Err(failures.Failure.Transport(message: f"The browser driver failed: {e.message}", operation: "session"))
    }
  }
  let stopped: Map[Any] = {}
  stopped
}

## Close the tab. The driver closes it when its input ends.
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
  Ok(())
}

proc evaluate(tab: Tab, function: Str, limit_ms: Int) -> Result[Any, Error] {
  let reply = exchange(tab.run_, tab.handle, {op: "evaluate", function: function}, limit_ms)?
  if !(json.get(reply, ["ok"], false) == true) {
    return Err(failures.Failure.Transport(message: model.as_text(json.get(reply, ["error"], null)) ?? "The browser evaluate failed.", operation: "session"))
  }
  json.get(reply, ["value"], null)
}

proc navigate(tab: Tab, url: Str, paths: List[Str], headers: List[Str], limit_ms: Int) -> Result[Str, Error] {
  let reply = exchange(tab.run_, tab.handle, {op: "navigate", url: url, paths: paths, headers: headers}, limit_ms)?
  if !(json.get(reply, ["ok"], false) == true) {
    return Err(failures.Failure.Transport(message: model.as_text(json.get(reply, ["error"], null)) ?? "The browser navigation failed.", operation: "session"))
  }
  let value = model.as_text(json.get(reply, ["value"], null))
  if value == null { fail "The page left the Instagram origin." }
  value
}

proc captured_response(tab: Tab, path: Str, headers: List[Str], limit_ms: Int) -> Result[Any, Error] {
  let reply = exchange(tab.run_, tab.handle, {op: "response", path: path, headers: headers}, limit_ms)?
  if !(json.get(reply, ["ok"], false) == true) {
    if json.get(reply, ["timed_out"], false) == true { return null }
    return Err(failures.Failure.Transport(message: model.as_text(json.get(reply, ["error"], null)) ?? "The browser response wait failed.", operation: "session"))
  }
  json.get(reply, ["value"], null)
}

pure page_url_path(url: Str) -> Str {
  let scheme = url.find("://")
  var after = url
  if scheme != null {
    let start = (scheme ?? 0) + 3
    let slash = url[start..].find("/")
    after = if slash == null { "/" } else { url[start + (slash ?? 0)..] }
  }
  after.split("?")[0].split("#")[0]
}

## Classify a page as checkpoint, warning, login redirect, unrecognized or ok.
export proc classify_page(url: Str, text: Str, operation: Str) -> Result[Str, Error] {
  if rx"(?i)checkpoint|challenge|verify your account|security check".matches(text)
    or rx"(?i)checkpoint|challenge".matches(url) {
    return Err(failures.Failure.Checkpoint(message: "Instagram presented a security checkpoint.", operation: operation))
  }
  if rx"(?i)action blocked|automated behavior|spam|temporarily blocked|suspended".matches(text) {
    return Err(failures.Failure.Warning(message: "Instagram presented an account warning.", operation: operation))
  }
  if "accounts/login" in url {
    return Err(failures.Failure.Auth(message: "Instagram redirected to the login page.", operation: operation))
  }
  if rx"(?i)sorry, this page isn't available|page not found".matches(text) { return "unrecognized" }
  "ok"
}

## Reject a saved page that is not the Saved tab or is unrecognizable.
export proc assert_saved_page(url: Str, text: Str, found: Int) -> Result[Unit, Error] {
  let pathname = page_url_path(url)
  if !rx"/saved/".matches(pathname + "/") {
    return Err(failures.Failure.Unrecognized(message: "Instagram opened another page instead of the Saved tab.", operation: "saved"))
  }
  if found == 0 and !rx"(?i)\bsaved\b".matches(text) {
    return Err(failures.Failure.Unrecognized(message: "Instagram showed no posts and no recognizable Saved tab.", operation: "saved"))
  }
  Ok(())
}

proc page_text(tab: Tab) -> Result[Str, Error] {
  let value = evaluate(tab, PAGE_TEXT_SCRIPT, 10000)?
  model.as_text(value) ?? ""
}

proc location_href(tab: Tab) -> Result[Str, Error] {
  let value = evaluate(tab, LOCATION_SCRIPT, 10000)?
  model.as_text(value) ?? ""
}

proc bctl(words: List[Str], limit: Duration) -> Result[Map[Any], Error] {
  let name = e"INSTAGRAM_ARCHIVE_BCTL" ?? "bctl"
  match process.capture(process.command_argv(name, [name, @words], timeout: limit)) {
    Ok(found) => {
      let out = found.stdout.decode_lossy().trim()
      let detail = found.stderr.decode_lossy().trim()
      let clipped = if detail == "" { out } else { detail }
      let clipped_value = if clipped.count_chars() > 400 { clipped[..400] } else { clipped }
      let result: Map[Any] = {ok: found.status.ok, out: out, detail: clipped_value}
      result
    }
    Err(e) => {
      let clipped = if e.message.count_chars() > 400 { e.message[..400] } else { e.message }
      let result: Map[Any] = {ok: false, out: "", detail: clipped}
      result
    }
  }
}

## Resolve the browser CDP endpoint from options and environment.
export proc endpoint(backend: Str?, session: Str?, cdp_url: Str?) -> Result[Str, Error] {
  let kind = backend ?? e"INSTAGRAM_ARCHIVE_BACKEND" ?? "helium"
  fail f"Unknown backend \"{kind}\" (expected \"helium\" or \"bctl\")." if kind not in ["helium", "bctl"]
  if cdp_url != null { return cdp_url ?? "" }
  if kind == "helium" { return "http://127.0.0.1:9222" }
  let name = session ?? e"INSTAGRAM_ARCHIVE_SESSION" ?? "instagram-archive"
  let up = bctl(["up", name, "--profile", name], 180s)?
  if !(json.get(up, ["ok"], false) == true) {
    let detail = model.as_text(json.get(up, ["detail"], null)) ?? ""
    fail f"The bctl session \"{name}\" is not available ({if detail == "" { "bctl failed" } else { detail }}). Run `bctl doctor`. Sign in once with `bctl profile login {name}`."
  }
  let minted = bctl(["cdp-url", name], 30s)?
  let url = model.as_text(json.get(minted, ["out"], null)) ?? ""
  if !(json.get(minted, ["ok"], false) == true) or url == "" {
    let detail = model.as_text(json.get(minted, ["detail"], null)) ?? ""
    fail f"bctl could not mint a CDP URL for session \"{name}\"{if detail == "" { "." } else { ": " + detail }}"
  }
  url
}

proc driver_path() -> Result[Path, Error] {
  let named = e"INSTAGRAM_ARCHIVE_SHADOWDRIVER" ?? ""
  if named != "" { return fp"{named}" }
  guard let found = process.which("shadowdriver-tab") else {
    fail "shadowdriver-tab is not on PATH. Install it from the shadowdriver repository with: cargo install --path . --bin shadowdriver-tab"
  }
  found
}

## Attach to a browser and open https://www.instagram.com/ in a hidden tab.
export proc open_tab(run_: control.Run, endpoint_url: Str) -> Result[Tab, Error] {
  let driver = driver_path()?
  let handle = process.spawn_duplex(process.command_argv(driver, [driver.display(), "-", "https://www.instagram.com"]), 48h)?
  let _ = handle.write_stdin(bytes.from_text(endpoint_url + "\n"), timeout: 5s)?
  let deadline = time.now() + 30000
  while true {
    control.check(run_)?
    match handle.read_stdout_line(LINE, timeout: 250ms) {
      Ok(found) => {
        break when found != null
        let detail = (handle.read_stderr(2000)? ?? b"no message").utf8()?.trim()
        return Err(failures.Failure.Transport(message: f"Could not open a browser tab: {detail}", operation: "session"))
      }
      Err(e) => {
        if time.now() > deadline {
          return Err(failures.Failure.Transport(message: f"The browser driver did not start: {e.message}", operation: "session"))
        }
      }
    }
  }
  let tab: Tab = {run_: run_, handle: handle}
  let _ = navigate(tab, HOME, [], [], 40000)?
  tab
}

proc session_account(tab: Tab, expected: Str?, operation: Str) -> Result[Str, Error] {
  let raw = evaluate(tab, SESSION_SCRIPT, 10000)?
  let page = model.object(raw)
  if json.get(page, ["challenged"], false) == true {
    return Err(failures.Failure.Checkpoint(message: "Instagram presented a security checkpoint.", operation: operation))
  }
  let signed_in = json.get(page, ["signedIn"], false) == true
  if !signed_in {
    return Err(failures.Failure.Auth(message: "Instagram is not signed in. Sign in at https://www.instagram.com/ in the attached browser.", operation: operation))
  }
  let account = model.as_text(json.get(page, ["accountId"], null)) ?? ""
  if account == "" {
    return Err(failures.Failure.Auth(message: "Instagram is not signed in. Sign in at https://www.instagram.com/ in the attached browser.", operation: operation))
  }
  if expected != null and account != expected {
    let wanted = expected ?? ""
    return Err(failures.Failure.AccountMismatch(message: f"The signed-in Instagram account changed. Expected {wanted} but found {account}. No data was saved.", expected: wanted, actual: account))
  }
  account
}

## Connect, verify the optional expected account and return the admitted client.
export proc connect(run_: control.Run, expected: Str?, backend: Str?, session: Str?, cdp_url: Str?) -> Result[Client, Error] {
  let url = endpoint(backend, session, cdp_url)?
  let tab = open_tab(run_, url)?
  var open_ = true
  defer { if open_ { let _ = close(tab) } }
  let account = session_account(tab, expected, "session")?
  open_ = false
  Client(tab: tab, account_id: account)
}

proc outcome_map(value: Any, operation: Str) -> Result[Map[Any], Error] {
  let found = value.require(Map[Any])
  if found is Err(_) {
    return Err(failures.Failure.Transport(message: f"Instagram {operation} returned an unexpected answer.", operation: operation))
  }
  found?
}

proc page_fetch(tab: Tab, url: Str, method: Str, headers: Map[Str], body: Str?, auth: Bool, operation: Str) -> Result[Map[Any], Error] {
  var header_map: Map[Any] = {}
  for name in headers.keys() { header_map[name] = headers[name] }
  let request: Map[Any] = {url: url, method: method, headers: header_map, body: body, auth: auth}
  let script = FETCH_SCRIPT.replace("__REQUEST__", with: json.encode(request)?)
  let value = evaluate(tab, script, 60000)?
  outcome_map(value, operation)
}

pure pow2(attempt: Int) -> Int {
  var value = 1
  for _ in range(attempt) { value *= 2 }
  value
}

proc http_date_ms(text: Str) -> Result[Int?, Error] {
  let found = rx"^[A-Za-z]{3}, ([0-9]{1,2}) ([A-Za-z]{3}) ([0-9]{4}) ([0-9]{2}):([0-9]{2}):([0-9]{2}) GMT$".captures(text.trim())
  if found.len() < 7 { return null }
  let month = match found[2].lower() {
    "jan" => 1
    "feb" => 2
    "mar" => 3
    "apr" => 4
    "may" => 5
    "jun" => 6
    "jul" => 7
    "aug" => 8
    "sep" => 9
    "oct" => 10
    "nov" => 11
    "dec" => 12
    else => 0
  }
  if month == 0 { return null }
  let day = found[1].parse_int() ?? 0
  let year = found[3].parse_int() ?? 0
  let hour = found[4].parse_int() ?? 0
  let minute = found[5].parse_int() ?? 0
  let second = found[6].parse_int() ?? 0
  match time.from_calendar(year: year, month: month, day: day, hour: hour, minute: minute, second: second, utc: true) {
    Ok(ns) => ns / 1000000
    Err(_) => null
  }
}

## Seconds to wait from a Retry-After header value.
export proc retry_after_seconds(value: Str?) -> Result[Float, Error] {
  if value == null { return 60.0 }
  let trimmed = (value ?? "").trim()
  if trimmed == "" { return 60.0 }
  match trimmed.parse_float() {
    Ok(found) => {
      if found == found and found > -1.0e308 and found < 1.0e308 {
        return if found > 0.0 { found } else { 0.0 }
      }
    }
    Err(_) => ()
  }
  let parsed = http_date_ms(trimmed)?
  if parsed == null { return 60.0 }
  let delta = ((parsed ?? 0) - time.now()).float() / 1000.0
  if delta > 0.0 { delta } else { 0.0 }
}

proc request_policy(tab: Tab, url: Str, method: Str, headers: Map[Str], body: Str?, auth: Bool, operation: Str, run_: control.Run) -> Result[Map[Any], Error] {
  var attempt = 0
  while true {
    control.check(run_)?
    let outcome = match try { page_fetch(tab, url, method, headers, body, auth, operation)? } {
      Ok(found) => found
      Err(e) => {
        if e is failures.Failure.Stopped {..} { return Err(e) }
        if attempt >= MAX_RETRIES {
          return Err(failures.Failure.Transport(message: f"Instagram request failed: {e.message}", operation: operation))
        }
        control.pause(run_, RETRY_BASE_MS * pow2(attempt))?
        attempt += 1
        continue
      }
    }
    let status = match json.get(outcome, ["status"], 0).require(Int) {
      Ok(found) => found
      Err(_) => 0
    }
    if status == 429 {
      let wait_value = retry_after_seconds(model.as_text(json.get(outcome, ["retryAfter"], null)))?
      let wait_ms = (wait_value * 1000.0).round() ?? 60000
      return Err(failures.Failure.RateLimit(message: f"Instagram rate limited {operation}. Retry after {(wait_ms / 1000)}s.", operation: operation, retry_after_ms: wait_ms))
    }
    if status == 401 or status == 403 {
      return Err(failures.Failure.Auth(message: f"Instagram rejected the session for {operation}.", operation: operation))
    }
    if status == 0 or status >= 500 {
      if attempt >= MAX_RETRIES {
        return Err(failures.Failure.Transport(message: f"Instagram {operation} failed after retries (HTTP {status}).", operation: operation))
      }
      eprint f"Instagram {operation} paused after HTTP {status}; retrying."
      io.flush_stderr()
      control.pause(run_, RETRY_BASE_MS * pow2(attempt))?
      attempt += 1
      continue
    }
    return outcome
  }
  let empty: Map[Any] = {}
  empty
}

proc json_outcome(outcome: Map[Any], operation: Str) -> Result[Map[Any], Error] {
  let status = match json.get(outcome, ["status"], 0).require(Int) {
    Ok(found) => found
    Err(_) => 0
  }
  if status < 200 or status >= 300 {
    return Err(failures.Failure.Unrecognized(message: f"Instagram {operation} returned HTTP {status}.", operation: operation))
  }
  let text = model.as_text(json.get(outcome, ["text"], null))
  if text == null {
    return Err(failures.Failure.Shape(message: f"Instagram {operation} returned a non-JSON response.", operation: operation))
  }
  let decoded = json.decode(text ?? "")
  if decoded is Err(_) {
    return Err(failures.Failure.Shape(message: f"Instagram {operation} returned a non-JSON response.", operation: operation))
  }
  let value = decoded ?? null
  let map = value.require(Map[Any])
  if map is Err(_) {
    return Err(failures.Failure.Shape(message: f"Instagram {operation} returned a non-object response.", operation: operation))
  }
  map?
}

proc query_script(tab: Tab, doc_id: Str, variables: Map[Any], friendly: Str, operation: Str) -> Result[Map[Any], Error] {
  let input: Map[Any] = {docId: doc_id, variables: variables, friendly: friendly}
  let script = QUERY_SCRIPT.replace("__INPUT__", with: json.encode(input)?)
  let value = evaluate(tab, script, 60000)?
  outcome_map(value, operation)
}

pure error_message(value: Any) -> Str {
  let map = value.require(Map[Any])
  if map is Err(_) { return "" }
  let record = map?
  if !("message" in record) { return "" }
  model.as_text(json.get(record, ["message"], null)) ?? ""
}

pure js_string(value: Any) -> Str {
  match value.require(Str) {
    Ok(found) => found
    Err(_) => match value.require(Int) {
      Ok(found) => f"{found}"
      Err(_) => match value.require(Float) {
        Ok(found) => f"{found}"
        Err(_) => match value.require(Bool) {
          Ok(found) => if found { "true" } else { "false" }
          Err(_) => match value.require(List[Any]) {
            Ok(_) => ""
            Err(_) => match value.require(Map[Any]) {
              Ok(_) => "[object Object]"
              Err(_) => "null"
            }
          }
        }
      }
    }
  }
}

pure connection_page(outcome: Map[Any], operation: Str, connection_key: Str) -> Result[Page, Error] {
  let status = match json.get(outcome, ["status"], 0).require(Int) {
    Ok(found) => found
    Err(_) => 0
  }
  if status == 429 {
    return Err(failures.Failure.RateLimit(message: f"Instagram rate limited {operation}.", operation: operation, retry_after_ms: 60000))
  }
  let text = model.as_text(json.get(outcome, ["text"], null))
  if text == null {
    return Err(failures.Failure.Shape(message: f"Instagram {operation} returned a non-JSON response.", operation: operation))
  }
  let decoded = json.decode(text ?? "")
  if decoded is Err(_) {
    return Err(failures.Failure.Shape(message: f"Instagram {operation} returned a non-JSON response.", operation: operation))
  }
  let value = decoded ?? null
  let root_result = value.require(Map[Any])
  if root_result is Err(_) {
    return Err(failures.Failure.Shape(message: f"Instagram {operation} returned an unrecognized response.", operation: operation))
  }
  let payload = root_result?
  if !("status" in payload) or !("data" in payload) {
    return Err(failures.Failure.Shape(message: f"Instagram {operation} returned an unrecognized response.", operation: operation))
  }
  if "errors" in payload {
    if json.get(payload, ["errors"], null).require(List[Any]) is Err(_) {
      return Err(failures.Failure.Shape(message: f"Instagram {operation} returned an unrecognized response.", operation: operation))
    }
  }
  if model.number_equal(json.get(payload, ["status"], null), 429.0) {
    return Err(failures.Failure.RateLimit(message: f"Instagram rate limited {operation}.", operation: operation, retry_after_ms: 60000))
  }
  if !model.number_equal(json.get(payload, ["status"], null), 200.0) {
    var messages: List[Str] = []
    let errors = model.array(json.get(payload, ["errors"], null))
    for item in errors {
      let message = error_message(item)
      if message != "" and messages.len() < 2 { messages += [message] }
    }
    let detail = messages.join("; ")
    let summary_raw = json.get(payload, ["errorSummary"], null)
    let summary = if summary_raw == null { "unknown error" } else { js_string(summary_raw) }
    let rendered = if detail == "" { summary } else { detail }
    return Err(failures.Failure.Unrecognized(message: f"Instagram query failed for {operation}: {rendered}", operation: operation))
  }
  let data_raw = json.get(payload, ["data"], null)
  if data_raw == null {
    return Err(failures.Failure.Shape(message: f"Instagram query had no data for {operation}.", operation: operation))
  }
  let data_result = data_raw.require(Map[Any])
  if data_result is Err(_) {
    return Err(failures.Failure.Shape(message: f"Instagram query had no data for {operation}.", operation: operation))
  }
  let data = data_result?
  let connection_raw = json.get(data, [connection_key], null)
  let connection_result = connection_raw.require(Map[Any])
  if connection_result is Err(_) {
    return Err(failures.Failure.Shape(message: f"Instagram query had no feed connection for {operation}.", operation: operation))
  }
  let connection = connection_result?
  let edges = json.get(connection, ["edges"], null).require(List[Any])
  let page_info = json.get(connection, ["page_info"], null).require(Map[Any])
  if edges is Err(_) or page_info is Err(_) {
    return Err(failures.Failure.Shape(message: f"Instagram query had no feed connection for {operation}.", operation: operation))
  }
  let info = page_info?
  if !("has_next_page" in info) or !("end_cursor" in info) {
    return Err(failures.Failure.Shape(message: f"Instagram query had no feed connection for {operation}.", operation: operation))
  }
  let has_next_result = json.get(info, ["has_next_page"], null).require(Bool)
  let end_raw = json.get(info, ["end_cursor"], null)
  var end_cursor: Str? = null
  if end_raw != null {
    end_cursor = model.as_text(end_raw)
    if end_cursor == null {
      return Err(failures.Failure.Shape(message: f"Instagram query had no feed connection for {operation}.", operation: operation))
    }
  }
  if has_next_result is Err(_) {
    return Err(failures.Failure.Shape(message: f"Instagram query had no feed connection for {operation}.", operation: operation))
  }
  var posts: List[Any] = []
  for edge in edges? {
    let map = edge.require(Map[Any])
    if map is Err(_) {
      posts += [null]
    } else if "node" in map? {
      posts += [map?.get("node") ?? null]
    } else {
      posts += [null]
    }
  }
  Page(posts: posts, cursor: end_cursor, has_next: has_next_result?)
}

pure decode_form_piece(text: Str) -> Result[Str, Error] { text.replace("+", with: " ").percent_decode() }

pure decode_form(body: Str) -> Result[Map[Str], Error] {
  var out: Map[Str] = {}
  for part in body.split("&") {
    if part == "" { continue }
    let pieces = part.split("=", maxsplit: 1)
    let key = decode_form_piece(pieces[0])?
    let value = if pieces.len() > 1 { decode_form_piece(pieces[1])? } else { "" }
    out[key] = value
  }
  out
}

proc captured_query(tab: Tab, friendly: Str, operation: Str) -> Result[Any, Error] {
  let value = evaluate(tab, CHECK_CAPTURE_SCRIPT, 10000)?
  let list = model.array(value)
  for item in list {
    let entry = model.object(item)
    let body = model.as_text(json.get(entry, ["body"], null)) ?? ""
    if body == "" { continue }
    let form = decode_form(body)?
    if (form.get("fb_api_req_friendly_name") ?? "") != friendly { continue }
    let doc_id = form.get("doc_id") ?? ""
    let raw_variables = form.get("variables") ?? ""
    if doc_id == "" or raw_variables == "" {
      return Err(failures.Failure.Unrecognized(message: "Query was missing doc_id or variables.", operation: operation))
    }
    let decoded = json.decode(raw_variables)
    if decoded is Err(_) {
      return Err(failures.Failure.Unrecognized(message: "Query variables were not JSON.", operation: operation))
    }
    let vars_result = (decoded ?? null).require(Map[Any])
    if vars_result is Err(_) {
      return Err(failures.Failure.Unrecognized(message: "Query variables were not an object.", operation: operation))
    }
    var vars: Map[Any] = {...vars_result?}
    vars = vars.remove("after")
    vars = vars.remove("before")
    let out: Map[Any] = {doc_id: doc_id, variables: vars}
    return out
  }
  null
}

proc trigger_script(kind: Str, username: Str) -> Str {
  let encoded = fsutil.encode_uri_component(username)
  let target = if kind == "tagged" { "/" + encoded + "/tagged/" } else { "/" + encoded + "/" }
  let base = "/" + encoded + "/"
  TRIGGER_SCRIPT.replace("__TARGET__", with: fsutil.json_string(target)).replace("__BASE__", with: fsutil.json_string(base))
}

## Capture the profile or tagged page query document id and variables from page traffic.
export proc open_profile(tab: Tab, username: Str, kind: Str, run_: control.Run) -> Result[ProfileSession, Error] {
  let friendly = if kind == "tagged" { TAGGED_QUERY_NAME } else { PROFILE_QUERY_NAME }
  let operation = if kind == "tagged" { "profile.tagged" } else { "profile.posts" }
  let connection_key = if kind == "tagged" { TAGGED_CONNECTION_KEY } else { PROFILE_CONNECTION_KEY }
  let encoded = fsutil.encode_uri_component(username)
  let url = "https://www.instagram.com/" + encoded + "/" + (if kind == "tagged" { "tagged/" } else { "" })
  let _ = navigate(tab, url, ["/api/graphql"], [], 40000)?
  let _ = evaluate(tab, HOOK_SCRIPT, 10000)?
  let deadline = time.now() + 20000
  var triggered = false
  while time.now() < deadline {
    control.check(run_)?
    let current_url = location_href(tab)?
    let text = page_text(tab)?
    let _ = classify_page(current_url, text, operation)?
    let found = captured_query(tab, friendly, operation)?
    if found != null {
      let captured = model.object(found)
      let doc_id = model.as_text(json.get(captured, ["doc_id"], null))
      let variables = model.object(json.get(captured, ["variables"], null))
      if doc_id != null {
        let session: ProfileSession = {username: username, kind: kind, doc_id: doc_id, variables: variables, preload: null, friendly: friendly, connection_key: connection_key, operation: operation}
        return session
      }
    }
    if !triggered {
      let _ = evaluate(tab, trigger_script(kind, username), 15000)?
      triggered = true
    }
    control.pause(run_, 250)?
  }
  let current_url = location_href(tab)?
  let text = page_text(tab)?
  let _ = classify_page(current_url, text, operation)?
  Err(failures.Failure.Unrecognized(message: f"The page did not issue {friendly}.", operation: operation))
}

## Read one profile or tagged feed page.
export proc profile_page(tab: Tab, session: ProfileSession, cursor: Str?, run_: control.Run) -> Result[Page, Error] {
  let operation = model.as_text(json.get(session, ["operation"], null)) ?? "profile.posts"
  let friendly = model.as_text(json.get(session, ["friendly"], null)) ?? PROFILE_QUERY_NAME
  let connection_key = model.as_text(json.get(session, ["connection_key"], null)) ?? PROFILE_CONNECTION_KEY
  let kind = model.as_text(json.get(session, ["kind"], null)) ?? "profile"
  let preload = json.get(session, ["preload"], null)
  if preload != null and cursor == null {
    return connection_page(model.object(preload), operation, connection_key)
  }
  let doc_id = model.as_text(json.get(session, ["doc_id"], null))
  if doc_id == null {
    return Err(failures.Failure.Unrecognized(message: f"The page did not issue {friendly}.", operation: operation))
  }
  let base = model.object(json.get(session, ["variables"], null))
  var vars: Map[Any] = {...base}
  if kind == "profile" {
    vars["username"] = model.as_text(json.get(session, ["username"], null)) ?? ""
  }
  vars = vars.remove("after")
  vars = vars.remove("before")
  if cursor != null { vars["after"] = cursor }
  let outcome = query_script(tab, doc_id ?? "", vars, friendly, operation)?
  connection_page(outcome, operation, connection_key)
}

## Record the first page response body captured by navigation as a preload.
export proc preload_page(tab: Tab, kind: Str) -> Result[Any, Error] {
  let response = captured_response(tab, "/api/graphql", ["x-rate-limit-remaining"], 250)?
  if response == null { return null }
  let entry = model.object(response)
  let status = match json.get(entry, ["status"], 0).require(Int) {
    Ok(found) => found
    Err(_) => 0
  }
  let body = model.as_text(json.get(entry, ["body"], null)) ?? ""
  if status != 200 { return null }
  let decoded = json.decode(body)
  if decoded is Err(_) { return null }
  let payload = model.object(decoded ?? null)
  let wrapped = json.encode({status: 200, data: json.get(payload, ["data"], null), errors: model.array(json.get(payload, ["errors"], null)), errorSummary: json.get(payload, ["errorSummary"], null)})?
  let outcome: Map[Any] = {status: 200, text: wrapped, retryAfter: null}
  let connection_key = if kind == "tagged" { TAGGED_CONNECTION_KEY } else { PROFILE_CONNECTION_KEY }
  let operation = if kind == "tagged" { "profile.tagged" } else { "profile.posts" }
  match connection_page(outcome, operation, connection_key) {
    Ok(page) => {
      let map: Map[Any] = {posts: page.posts, cursor: page.cursor, has_next: page.has_next}
      map
    }
    Err(_) => null
  }
}

## Read saved post shortcodes by scrolling the Saved tab.
export proc saved_shortcodes(tab: Tab, username: Str?, run_: control.Run) -> Result[List[Str], Error] {
  let path = if username == null { "/saved/all-posts/" } else { "/" + fsutil.encode_uri_component(username ?? "") + "/saved/all-posts/" }
  let _ = navigate(tab, "https://www.instagram.com" + path, [], [], 45000)?
  let anchor_deadline = time.now() + 10000 * run_.pace / 100
  while true {
    control.check(run_)?
    let present = evaluate(tab, SAVED_ANCHOR_SCRIPT, 10000)?
    if present == true { break }
    if time.now() >= anchor_deadline { break }
    control.pause(run_, 100)?
  }
  let text = page_text(tab)?
  if rx"(?i)log in|sign in".matches(text) and !rx"(?i)saved".matches(text) {
    return Err(failures.Failure.Auth(message: "Instagram saved collection requires a signed-in browser.", operation: "saved"))
  }
  var seen: Map[Bool] = {}
  var ordered: List[Str] = []
  var stale = 0
  for _ in range(150) {
    control.check(run_)?
    let codes_value = evaluate(tab, SAVED_CODES_SCRIPT, 10000)?
    let codes = model.array(codes_value)
    let before = ordered.len()
    for item in codes {
      let code = model.as_text(item)
      if code != null and code? not in seen {
        seen[code?] = true
        ordered += [code?]
      }
    }
    stale = if ordered.len() == before { stale + 1 } else { 0 }
    if stale >= 8 { break }
    let _ = evaluate(tab, SCROLL_SCRIPT, 10000)?
    control.pause(run_, 500)?
  }
  let url = location_href(tab)?
  let final_text = page_text(tab)?
  assert_saved_page(url, final_text, ordered.len())?
  ordered
}

## Read the media exposed by the post page's embedded Relay web-info state.
export proc post_page(tab: Tab, shortcode: Str, run_: control.Run) -> Result[List[Map[Any]], Error] {
  let _ = navigate(tab, "https://www.instagram.com/p/" + fsutil.encode_uri_component(shortcode) + "/", [], [], 40000)?
  let scripts_value = evaluate(tab, POST_SCRIPTS_SCRIPT, 15000)?
  let scripts = [model.as_text(item) ?? "" for item in model.array(scripts_value)]
  let media = model.parse_post_media(scripts, shortcode)
  if media.is_empty() {
    return Err(failures.Failure.MediaUnavailable(message: f"Instagram did not expose media for {shortcode}.", shortcode: shortcode))
  }
  media
}

## Fetch a media URL without session cookies, enforcing the size limit.
export proc media_bytes(url: Str, max_bytes: Int, run_: control.Run) -> Result[Bytes, Error] {
  control.check(run_)?
  let response = net.open({method: "GET", url: url, headers: [{name: "Accept", value: "*/*"}, {name: "Referer", value: "https://www.instagram.com/"}]})?
  let status = response.status
  if status < 200 or status >= 300 {
    let _ = response.close()
    fail f"HTTP {status}"
  }
  var declared: Int? = null
  for header in response.headers {
    if header.name.lower() == "content-length" {
      match header.value.trim().parse_int() {
        Ok(found) => { declared = found }
        Err(_) => ()
      }
      break
    }
  }
  if max_bytes > 0 and declared != null and declared? > max_bytes {
    let size = declared ?? 0
    let _ = response.close()
    return Err(failures.Failure.MediaTooLarge(message: f"Media exceeds the size limit ({size} bytes).", bytes: size))
  }
  var chunks: List[Bytes] = []
  var total = 0
  while true {
    control.check(run_)?
    let chunk = match response.read(65536, timeout: 250ms) {
      Ok(found) => found,
      Err(NetError.Timeout {..}) => { continue }
      Err(e) => {
        let _ = response.close()
        Err(e)?
      }
    }
    if chunk == null { break }
    let data = chunk ?? b""
    if max_bytes > 0 and total + data.len() > max_bytes {
      let size = total + data.len()
      let _ = response.close()
      return Err(failures.Failure.MediaTooLarge(message: f"Media exceeds the size limit ({size} bytes).", bytes: size))
    }
    chunks += [data]
    total += data.len()
  }
  let _ = response.close()
  bytes.concat(chunks)
}

proc following_url(account_id: Str, cursor: Str?) -> Str {
  var url = "https://www.instagram.com/api/v1/friendships/" + fsutil.encode_uri_component(account_id) + "/following/?count=20"
  if cursor != null { url += "&max_id=" + fsutil.encode_uri_component(cursor ?? "") }
  url
}

## Read one page of the signed-in account's following list.
export proc following_page(tab: Tab, account_id: Str, cursor: Str?, run_: control.Run) -> Result[Map[Any], Error] {
  let headers: Map[Str] = {
    Accept: "*/*",
    Origin: "https://www.instagram.com",
    Referer: f"https://www.instagram.com/{account_id}/",
    "X-IG-App-ID": "936619743392459",
    "X-ASBD-ID": "359341",
    "X-IG-WWW-Claim": "0",
    "X-Requested-With": "XMLHttpRequest",
  }
  let outcome = request_policy(tab, following_url(account_id, cursor), "GET", headers, null, true, "following", run_)?
  control.check(run_)?
  let payload = json_outcome(outcome, "following")?
  let users = if json.get(payload, ["users"], null).require(List[Any]) is Ok(_) { model.array(json.get(payload, ["users"], null)) } else { [] }
  let next_raw = json.get(payload, ["next_max_id"], null)
  let next = model.as_text(next_raw)
  let next_cursor = if next == null or next == "" { null } else { next }
  let out: Map[Any] = {users: users, cursor: next_cursor}
  out
}

## Read the whole following list, paging until the cursor ends or repeats.
export proc list_following(tab: Tab, account_id: Str, run_: control.Run) -> Result[List[Str], Error] {
  var names: List[Str] = []
  var cursor: Str? = null
  while true {
    if control.interrupted(run_)? { break }
    let page = following_page(tab, account_id, cursor, run_)?
    for user in model.array(json.get(page, ["users"], null)) {
      let name = model.as_text(json.get(model.object(user), ["username"], null))
      if name != null { names += [name?] }
    }
    control.progress(run_, "following", names.len(), names.len(), "")?
    let next = model.as_text(json.get(page, ["cursor"], null))
    if next == null or next == cursor { break }
    cursor = next
  }
  names
}

## Resolve a username to its numeric user id through web_profile_info.
export proc profile_info(tab: Tab, username: Str, run_: control.Run) -> Result[Str, Error] {
  let url = "https://www.instagram.com/api/v1/users/web_profile_info/?username=" + fsutil.encode_uri_component(username)
  let outcome = request_policy(tab, url, "GET", {}, null, true, "profile.info", run_)?
  let payload = json_outcome(outcome, "profile.info")?
  let data = model.object(json.get(payload, ["data"], null))
  let user = model.object(json.get(data, ["user"], null))
  let id = model.as_text(json.get(user, ["id"], null))
  if id == null or id == "" {
    return Err(failures.Failure.Shape(message: "Instagram profile info had no user id.", operation: "profile.info"))
  }
  control.check(run_)?
  id
}

## Read media info, preserving only failures that park the job.
export proc media_info(tab: Tab, media_id: Str, run_: control.Run) -> Result[Map[Any], Error] {
  let url = "https://www.instagram.com/api/v1/media/" + fsutil.encode_uri_component(media_id) + "/info/"
  let outcome = request_policy(tab, url, "GET", {}, null, false, "media.info", run_)?
  control.check(run_)?
  json_outcome(outcome, "media.info")
}

## Resolve authenticated DASH video and audio tracks, or null when unavailable.
export proc hq_tracks(tab: Tab, shortcode: Str, run_: control.Run) -> Result[Any, Error] {
  control.check(run_)?
  let media_id = match model.shortcode_to_media_id(shortcode) {
    Ok(found) => found
    Err(_) => { return null }
  }
  let payload = match try { media_info(tab, media_id, run_) } {
    Ok(found) => found
    Err(e) => {
      if e is failures.Failure.Auth {..} or e is failures.Failure.RateLimit {..} or e is failures.Failure.Checkpoint {..} or e is failures.Failure.Warning {..} {
        return Err(e)
      }
      return null
    }
  }
  let items = model.array(json.get(payload, ["items"], null))
  if items.is_empty() { return null }
  let item = model.object(items[0])
  let manifest = model.as_text(json.get(item, ["video_dash_manifest"], null))
  if manifest == null or manifest == "" { return null }
  model.parse_dash_tracks(manifest ?? "")
}
