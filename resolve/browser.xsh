##! Bypass.vip requests through one visible Shadowdriver tab.

use control
use shadowdriver

## An open visible tab on the bypass.vip origin. An hCaptcha token belongs to
## the page that asked for it, so a person must be able to act in this tab.
export type Tab = {run_: control.Run, handle: ProcessHandle}

proc settle(run_: control.Run, pending: shadowdriver.Pending) -> Result[Any, Error] {
  while true {
    control.check(run_)?
    if let found = shadowdriver.poll(pending)? { return found.value }
  }
}

proc call(tab: Tab, command: Map[Any], limit_ms: Int) -> Result[Any, Error] {
  settle(tab.run_, shadowdriver.send(tab.handle, command, limit_ms)?)
}

## Close the tab.
export proc close(tab: Tab) -> Result[Unit, Error] { shadowdriver.close(tab.handle) }

## Attach to a CDP endpoint and open a visible tab restricted to an origin.
export proc open(run_: control.Run, endpoint: Str, origin: Str) -> Result[Tab, Error] {
  let pending = shadowdriver.start(shadowdriver.executable("RESOLVE")?, endpoint, [origin], visible: true)?
  let handle = pending.handle
  var ready = false
  defer { if !ready { handle.cancel() } }
  let _ = settle(run_, pending)?
  ready = true
  Ok(Tab(run_:, handle:))
}

## Navigate the tab to an origin URL.
export proc navigate(tab: Tab, url: Str, timeout_ms: Int) -> Result[Unit, Error] {
  let _ = call(tab, {op: "navigate", url}, timeout_ms)?
  Ok(())
}

## Evaluate one trusted JavaScript function in the tab.
export proc evaluate(tab: Tab, function_code: Str, timeout_ms: Int) -> Result[Any, Error] {
  call(tab, {op: "evaluate", function: function_code}, timeout_ms)
}

## Bring the tab to the front, for a person to act in it.
export proc reveal(tab: Tab, timeout_ms: Int) -> Result[Unit, Error] {
  let _ = call(tab, {op: "reveal"}, timeout_ms)?
  Ok(())
}
