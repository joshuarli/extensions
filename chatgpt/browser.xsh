##! Send browser commands through a Shadowdriver tab.

## A running Shadowdriver tab.
export type Tab = {handle: ProcessHandle}

## Open the ChatGPT origin through a supplied Shadowdriver executable.
export proc open(driver: Path, endpoint: Str) -> Result[Tab, Error] {
  let handle = process.spawn_duplex(process.command_argv(driver, [driver.display(), "-", "https://chatgpt.com"]), 48h)?
  var ready = false
  defer { if !ready { handle.cancel() } }
  let data = bytes.from_text(endpoint + "\n")
  var sent = 0
  while sent < data.len() {
    let written = handle.write_stdin(data.slice(sent), timeout: 5s)?
    fail "The browser driver stopped while connecting." if written == 0
    sent += written
  }
  let greeting = handle.read_stdout_line(1048576, timeout: 30s)?
  fail "The browser driver closed while connecting." if greeting == null
  let tab = Tab(handle:)
  let _ = call(tab, {op: "navigate", url: "https://chatgpt.com/", paths: [], headers: []}, 40000)?
  ready = true
  tab
}

## Send a command and return its result without logging command contents.
export proc call(tab: Tab, command: Map[Any], timeout_ms: Int) -> Result[Any, Error] {
  var payload = command
  payload["timeout_ms"] = timeout_ms
  let data = bytes.from_text(json.encode(payload)? + "\n")
  var sent = 0
  while sent < data.len() {
    let written = tab.handle.write_stdin(data.slice(sent), timeout: 5s)?
    fail "The browser driver stopped while sending a command." if written == 0
    sent += written
  }
  let response = tab.handle.read_stdout_line(40 * 1024 * 1024, timeout: time.millis(timeout_ms + 10000))?
  if response == null { fail "The browser driver closed before answering." }
  let reply = json.decode(response as Str)?
  if json.get(reply, ["ok"], false) != true { fail "The browser command failed." }
  json.get(reply, ["value"], null)
}

## Close and reap the driver.
export proc close(tab: Tab) -> Result[Unit, Error] {
  if let Err(_) = tab.handle.close_stdin() {
    tab.handle.cancel()
    return Ok(())
  }
  tab.handle.cancel()
  Ok(())
}
