##! Bypass.vip browser session through one shadowdriver-tab tab.

use control

## An open visible tab on the bypass.vip origin. The tab is visible from
## the start: a hidden tab's hCaptcha challenge never reaches a human.
export type Tab = {run_: control.Run, handle: ProcessHandle, origin: Str}

const LINE = 40 * 1024 * 1024

## The shadowdriver-tab executable path.
export proc driver() -> Result[Path, Error] {
  let named = e"RESOLVE_SHADOWDRIVER" ?? ""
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

## Attach to a CDP endpoint and open a visible tab restricted to an origin.
export proc open(run_: control.Run, driver_path: Path, control_url: Str, origin: Str) -> Result[Tab, Error] {
  let handle = process.spawn_duplex(process.command_argv(driver_path, [driver_path.display(), "-", origin, "--visible"]), 48h)?
  var ready = false
  defer { if !ready { handle.cancel() } }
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
  ready = true
  Ok(Tab(run_:, handle:, origin:))
}

## Navigate the hidden tab to an origin URL and return the final URL.
export proc navigate(tab: Tab, url: Str, timeout_ms: Int) -> Result[Str, Error] {
  let found = call(tab.run_, tab.handle, {op: "navigate", url}, timeout_ms + 5000)?
  Ok(found.require(Str) ?? "")
}

## Evaluate one trusted JavaScript function in the tab.
export proc evaluate(tab: Tab, function_code: Str, timeout_ms: Int) -> Result[Any, Error] {
  call(tab.run_, tab.handle, {op: "evaluate", function: function_code}, timeout_ms + 5000)
}

## Bring the attached tab to the front, for a person to act in it.
export proc reveal(tab: Tab, timeout_ms: Int = 30000) -> Result[Unit, Error> {
  let _ = call(tab.run_, tab.handle, {op: "reveal"}, timeout_ms)?
  Ok(())
}

## Capture the viewport as PNG bytes.
export proc screenshot(tab: Tab, timeout_ms: Int = 30000) -> Result[Bytes, Error> {
  screenshot_clip(tab, null, timeout_ms)
}

## A CSS-pixel rectangle.
export type Clip = {x: Int, y: Int, w: Int, h: Int}

## Capture a CSS-pixel rectangle as PNG bytes.
export proc screenshot_clip(tab: Tab, clip: Clip?, timeout_ms: Int = 30000) -> Result[Bytes, Error> {
  let command: Map[Any] = if let box = clip {
    {op: "screenshot", x: box.x, y: box.y, width: box.w, height: box.h}
  } else {
    {op: "screenshot"}
  }
  let found = call(tab.run_, tab.handle, command, timeout_ms)?
  let record = found.require(Map[Any])?
  let data = json.get(record, ["data"], "").require(Str) ?? ""
  if data == "" { fail "The browser returned an empty screenshot." }
  data.base64_decode()?
}

## Click at CSS-pixel viewport coordinates.
export proc click(tab: Tab, x: Int, y: Int, timeout_ms: Int = 10000) -> Result[Unit, Error> {
  let _ = call(tab.run_, tab.handle, {op: "click", x: x, y: y}, timeout_ms)?
  Ok(())
}
