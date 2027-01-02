# Stands in for shadowdriver-tab and answers from a scenario directory.
#
# The first argument is "-" and the first line of input names a scenario
# directory (RESOLVE_TEST_SCENARIO). The driver reads that directory on
# each call, so a test can change the page state mid-run by writing files.
# A "hold" file pauses one poll until the test removes it, then writes
# "clear" so the next submit or poll returns the resolved result.
# "state" holds the submit outcome: resolved (with a result URL in
# "result"), error (with a message in "message"), or pending. After a
# "pending" submit, a "clear" file appearing in the scenario marks the
# challenge as completed and the next poll or submit returns the result.
# Every op is appended to "requests" in the scenario directory.

const ORIGIN = "https://bypass.vip"

proc say(value: Any) {
  io.write_stdout(json.encode({ok: true, value: value})? + "\n")
  io.flush_stdout()
}

proc refuse(message: Str) {
  io.write_stdout(json.encode({ok: false, error: message, timed_out: false})? + "\n")
  io.flush_stdout()
}

proc log_line(dir: Path, line: Str) -> Result[Unit, Error] {
  let file = dir / "requests"
  let old = if file.exists()? { file.read_text()? } else { "" }
  file.write(old + line + "\n")?
  Ok(())
}

proc read_state(dir: Path) -> Result[Str, Error] {
  let file = dir / "state"
  if !file.exists()? { return "pending" }
  file.read_text()?.trim()
}

proc read_text_or(dir: Path, name: Str, fallback: Str) -> Result[Str, Error> {
  let file = dir / name
  if !file.exists()? { return fallback }
  file.read_text()?.trim()
}

proc submit_answer(dir: Path) -> Result[Map[Any], Error] {
  let state = read_state(dir)?
  let cleared = (dir / "clear").exists()?
  if state == "pending" and cleared { let out: Map[Any] = {kind: "resolved", result: read_text_or(dir, "result", "")?, message: null}; return Ok(out) }
  if state == "resolved" { let out: Map[Any] = {kind: "resolved", result: read_text_or(dir, "result", "")?, message: null}; return Ok(out) }
  if state == "error" { let out: Map[Any] = {kind: "error", result: null, message: read_text_or(dir, "message", "Bypass.vip failed.")?}; return Ok(out) }
  let out: Map[Any] = {kind: "pending", result: null, message: null}
  Ok(out)
}

proc poll_answer(dir: Path) -> Result[Map[Any]?, Error] {
  let hold = dir / "hold"
  if hold.exists()? {
    hold.rename(to: dir / "held")?
    while (dir / "held").exists()? { time.sleep(20ms) }
  }
  let state = read_state(dir)?
  let cleared = (dir / "clear").exists()?
  if state == "pending" and !cleared { return null }
  if state == "resolved" or (state == "pending" and cleared) {
    let out: Map[Any] = {kind: "resolved", result: read_text_or(dir, "result", "")?, message: null}
    return Ok(out)
  }
  if state == "error" { let out: Map[Any] = {kind: "error", result: null, message: read_text_or(dir, "message", "Bypass.vip failed.")?}; return Ok(out) }
  null
}

proc link_of(function_code: Str) -> Str {
  let marker = "setValue.call(input, "
  let found = function_code.find(marker)
  if found == null { return "" }
  let start = (found ?? 0) + marker.byte_len()
  let end = function_code.find(");", start) ?? function_code.byte_len()
  function_code.byte_slice(start, end - start).trim()
}

cli main(control: Str, origin: Str, visible: Bool = false) {
  exit 2 if control != "-" or origin != ORIGIN or !visible
  let endpoint = io.stdin_line()?.trim() ?? ""
  exit 2 if endpoint == ""
  let scenario = e"RESOLVE_TEST_SCENARIO" ?? ""
  exit 2 if scenario == ""
  let dir = fp"{scenario}"
  say(null)
  while true {
    let line = io.stdin_line()?
    exit 0 if line == ""
    let command = json.decode(line)?
    let op = json.get(command, ["op"], "").require(Str) ?? ""
    if op == "navigate" {
      let url = json.get(command, ["url"], "").require(Str) ?? ""
      log_line(dir, f"navigate {url}")?
      say(url)
    } else if op == "evaluate" {
      let function_code = json.get(command, ["function"], "").require(Str) ?? ""
      log_line(dir, f"evaluate {if "bypassInput" in function_code { "submit" } else { "poll" }}")?
      if "bypassInput" in function_code {
        log_line(dir, f"link {link_of(function_code)}")?
        say(submit_answer(dir)?)
      } else if "getBoundingClientRect" in function_code {
        if "const f = Array.from" in function_code { say({x: 701, y: 256, w: 520, h: 570}) } else { say(true) }
      } else if "devicePixelRatio" in function_code {
        say({dpr: 2.0})
      } else {
        say(poll_answer(dir)?)
      }
    } else if op == "screenshot" {
      say({data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8//8AAwMCAO+ip1sAAAAASUVORK5CYII="})?
    } else if op == "click" {
      let x = json.get(command, ["x"], 0).require(Int) ?? 0
      let y = json.get(command, ["y"], 0).require(Int) ?? 0
      log_line(dir, f"click {x} {y}")?
      say(null)
    } else if op == "reveal" {
      log_line(dir, "reveal")?
      say(null)
    } else if op == "show" {
      let url = json.get(command, ["url"], "").require(Str) ?? ""
      log_line(dir, f"show {url}")?
      say(null)
    } else if op == "hide" {
      log_line(dir, "hide")?
      say(null)
    } else {
      refuse("unknown op")
    }
  }
}
