##! Letterboxd requests through one Shadowdriver tab.

use control
use model

## An open hidden tab on the Letterboxd origin.
export type Tab = {run_: control.Run, handle: ProcessHandle}

## One loaded page snapshot.
export type PageContent = {url: Str, title: Str, html: Str, status: Int}

const LINE = 40 * 1024 * 1024
const PAGE_JS = r"""() => ({url: location.href, title: document.title, html: document.documentElement ? document.documentElement.outerHTML : "", status: (performance.getEntriesByType("navigation")[0] || {}).responseStatus || 0})"""
const FETCH_JS = r"""
async () => {
  const input = INPUT
  const controllers = input.urls.map(() => new AbortController())
  const tasks = input.urls.map(async (target, index) => {
    const controller = controllers[index]
    const timer = setTimeout(() => controller.abort(new DOMException("Letterboxd fetch timed out.", "TimeoutError")), input.timeout_ms)
    try {
      const response = await fetch(target, { credentials: "include", signal: controller.signal })
      return {
        status: response.status,
        url: response.url,
        cfMitigated: response.headers.get("cf-mitigated"),
        text: await response.text(),
      }
    } finally {
      clearTimeout(timer)
    }
  })
  try {
    return await Promise.all(tasks)
  } catch (error) {
    for (const controller of controllers) controller.abort(error)
    await Promise.allSettled(tasks)
    throw error
  }
}"""

## The shadowdriver-tab executable path.
export proc driver() -> Result[Path, Error] {
  var named = e"LETTERBOXD_SHADOWDRIVER" ?? ""
  if named == "" { named = e"X_ARCHIVE_SHADOWDRIVER" ?? "" }
  if named != "" { return fp"{named}" }
  guard let found = process.which("shadowdriver-tab") else {
    fail "shadowdriver-tab is not on PATH. Install it from the shadowdriver repository with: cargo install --path . --bin shadowdriver-tab"
  }
  found
}

proc call(run_: control.Run, handle: ProcessHandle, command: Map[Any], limit_ms: Int) -> Result[Any, Error] {
  var sending = command
  sending["timeout_ms"] = limit_ms
  let line = bytes.from_text(json.encode(sending)? + "\n")
  var sent = 0
  while sent < line.len() {
    match handle.write_stdin(line.slice(sent), timeout: 5s) {
      Ok(count) => sent += count
      Err(error) => fail f"The browser driver stopped: {error.message}"
    }
  }
  let deadline = time.now() + limit_ms + 10000
  while true {
    control.check(run_)?
    match handle.read_stdout_line(LINE, timeout: 250ms) {
      Ok(found) => {
        fail "The browser driver closed." if found == null
        let reply = json.decode(found as Str)?
        if json.get(reply, ["ok"], false) == true {
          return json.get(reply, ["value"], null)
        }
        let detail = json.get(reply, ["error"], "unknown").require(Str) ?? "unknown"
        fail f"The browser failed: {detail}"
      }
      Err(ProcessError.Timeout {..}) => {
        fail "The browser did not answer." if time.now() > deadline
      }
      Err(error) => fail f"The browser driver failed: {error.message}"
    }
  }
}

## Close the hidden tab. Ending the driver input also closes it.
export proc close(tab: Tab) -> Result[Unit, Error] {
  tab.handle.close_stdin()
  while true {
    if let Ok(found) = tab.handle.read_stdout(65536, timeout: 500ms) {
      break when found == null
    } else {
      break
    }
  }
  tab.handle.cancel()
  Ok(())
}

## Attach to a CDP endpoint and open a hidden tab restricted to an origin.
export proc open(run_: control.Run, driver_path: Path, control_url: Str, origin: Str) -> Result[Tab, Error] {
  let handle = process.spawn_duplex(process.command_argv(driver_path, [driver_path.display(), "-", origin]), 48h)?
  let _ = handle.write_stdin(bytes.from_text(control_url + "\n"), timeout: 5s)?
  let deadline = time.now() + 15000
  while true {
    control.check(run_)?
    match handle.read_stdout_line(LINE, timeout: 250ms) {
      Ok(found) => {
        break when found != null
        let detail = match handle.read_stderr(2000) {
          Ok(bytes) => {
            if bytes == null { "no message" } else {
              match bytes.utf8() {
                Ok(text) => text.trim()
                Err(_) => "no message"
              }
            }
          }
          Err(_) => "no message"
        }
        fail f"Could not open a browser tab: {detail}"
      }
      Err(error) => fail f"The browser driver did not start: {error.message}" if time.now() > deadline
    }
  }
  Ok(Tab(run_:, handle:))
}

## Navigate the tab to a URL and return the final URL.
export proc navigate(tab: Tab, url: Str, timeout_ms: Int) -> Result[Str, Error] {
  let found = call(tab.run_, tab.handle, {op: "navigate", url}, timeout_ms + 5000)?
  Ok(found.require(Str) ?? "")
}

## Evaluate one trusted JavaScript function in the tab.
export proc evaluate(tab: Tab, function_code: Str, timeout_ms: Int) -> Result[Any, Error] {
  call(tab.run_, tab.handle, {op: "evaluate", function: function_code}, timeout_ms + 5000)
}

## Read the current page snapshot.
export proc page_content(tab: Tab) -> Result[PageContent, Error] {
  let found = evaluate(tab, PAGE_JS, 10000)?
  found.require(PageContent)
}

## The JavaScript function that fetches a batch of Letterboxd URLs in the tab.
export pure fetch_function(urls: List[Str], timeout_ms: Int) -> Result[Str, Error] {
  let input = json.encode({urls: urls, timeout_ms: timeout_ms})?
  Ok(FETCH_JS.replace("INPUT", with: input))
}

## Fetch a batch of URLs in the tab with the browser's cookies.
export proc fetch_texts(tab: Tab, urls: List[Str], timeout_ms: Int) -> Result[List[model.FetchedText], Error] {
  let function_code = fetch_function(urls, timeout_ms)?
  let found = evaluate(tab, function_code, timeout_ms)?
  found.require(List[model.FetchedText])
}
