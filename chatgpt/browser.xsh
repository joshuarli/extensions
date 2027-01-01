##! Send browser commands through a Shadowdriver tab.

use shadowdriver

## A running Shadowdriver tab.
export type Tab = {handle: ProcessHandle}

## Open the ChatGPT origin through a supplied Shadowdriver executable.
export proc open(driver: Path, endpoint: Str) -> Result[Tab, Error] {
  let pending = shadowdriver.start(driver, endpoint, ["https://chatgpt.com"])?
  let handle = pending.handle
  var ready = false
  defer { if !ready { handle.cancel() } }
  let _ = shadowdriver.answer(pending)?
  let tab = Tab(handle:)
  let _ = call(tab, {op: "navigate", url: "https://chatgpt.com/", paths: [], headers: []}, 40000)?
  ready = true
  tab
}

## Send a command and return its result without logging command contents.
export proc call(tab: Tab, command: Map[Any], timeout_ms: Int) -> Result[Any, Error] {
  match shadowdriver.answer(shadowdriver.send(tab.handle, command, timeout_ms)?) {
    Ok(value) => value
    Err(shadowdriver.Failure.Driver {message}) => fail message
    # The driver's text for a failed command can quote the command.
    Err(_) => fail "The browser command failed."
  }
}

## Close the tab.
export proc close(tab: Tab) -> Result[Unit, Error] { shadowdriver.close(tab.handle) }
