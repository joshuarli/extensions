##! Letterboxd requests through one Shadowdriver tab.

use control
use shadowdriver

## An open hidden tab on the Letterboxd origin.
export type Tab = {run_: control.Run, handle: ProcessHandle, origin: Str}

## The shadowdriver-tab executable path.
export proc driver() -> Result[Path, Error] {
  let own = e"LETTERBOXD_SHADOWDRIVER" ?? ""
  shadowdriver.executable(if own == "" { "X_ARCHIVE" } else { "LETTERBOXD" })
}

proc settle(run_: control.Run, pending: shadowdriver.Pending) -> Result[Any, Error] {
  while true {
    control.check(run_)?
    if let found = shadowdriver.poll(pending)? { return found.value }
  }
}

proc call(tab: Tab, command: Map[Any], limit_ms: Int) -> Result[Any, Error] {
  settle(tab.run_, shadowdriver.send(tab.handle, command, limit_ms)?)
}

## Close the hidden tab.
export proc close(tab: Tab) -> Result[Unit, Error] { shadowdriver.close(tab.handle) }

## Attach to a CDP endpoint and open a hidden tab restricted to an origin.
export proc open(run_: control.Run, driver_path: Path, control_url: Str, origin: Str) -> Result[Tab, Error] {
  let pending = shadowdriver.start(driver_path, control_url, [origin])?
  let handle = pending.handle
  var ready = false
  defer { if !ready { handle.cancel() } }
  let _ = settle(run_, pending)?
  ready = true
  Ok(Tab(run_:, handle:, origin:))
}

## Navigate the hidden tab to an origin URL and return the final URL.
export proc navigate(tab: Tab, url: Str, timeout_ms: Int) -> Result[Str, Error] {
  let found = call(tab, {op: "navigate", url}, timeout_ms + 5000)?
  Ok(found.require(Str) ?? "")
}

## Evaluate one trusted JavaScript function in the tab.
export proc evaluate(tab: Tab, function_code: Str, timeout_ms: Int) -> Result[Any, Error] {
  call(tab, {op: "evaluate", function: function_code}, timeout_ms + 5000)
}

## Open an origin page in a visible tab in front of the user.
export proc show(tab: Tab, url: Str, timeout_ms: Int = 30000) -> Result[Unit, Error] {
  let _ = call(tab, {op: "show", url}, timeout_ms)?
  Ok(())
}

## Close the visible page opened by show, if any.
export proc hide(tab: Tab) -> Result[Unit, Error] {
  let _ = call(tab, {op: "hide"}, 5000)?
  Ok(())
}
