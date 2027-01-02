# Stands in for shadowdriver-tab and answers from a scenario directory.
#
# The first argument is "-" and the first line of input names a scenario
# directory (RESOLVE_TEST_SCENARIO). The driver reads that directory on
# each call, so a test can change the page state mid-run by writing files.
# "state" holds what the page shows after a submit: resolved (with a URL in
# "result"), error (with a message in "message"), check (an open hCaptcha
# check) or waiting. A "clear" file marks the check as completed. A "refusal"
# file holds why the form could not be submitted.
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
  if !file.exists()? { return "waiting" }
  file.read_text()?.trim()
}

proc read_text_or(dir: Path, name: Str, fallback: Str) -> Result[Str, Error> {
  let file = dir / name
  if !file.exists()? { return fallback }
  file.read_text()?.trim()
}

proc shown(dir: Path) -> Result[Map[Any], Error] {
  let state = if (dir / "clear").exists()? { "resolved" } else { read_state(dir)? }
  let text = if state == "resolved" {
    read_text_or(dir, "result", "")?
  } else if state == "error" {
    read_text_or(dir, "message", "")?
  } else {
    ""
  }
  let out: Map[Any] = {kind: state, text: text}
  Ok(out)
}

proc link_of(function_code: Str) -> Str {
  let marker = "input.value = "
  let found = function_code.find(marker)
  if found == null { return "" }
  let start = (found ?? 0) + marker.byte_len()
  let end = function_code.find(";", start) ?? function_code.byte_len()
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
        if (dir / "refusal").exists()? { say(read_text_or(dir, "refusal", "")?) } else { say(null) }
      } else {
        say(shown(dir)?)
      }
    } else if op == "reveal" {
      log_line(dir, "reveal")?
      say(null)
    } else {
      refuse("unknown op")
    }
  }
}
