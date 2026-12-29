# Stands in for shadowdriver-tab. The first input line names a scenario directory holding:
# viewer (account id), handle, responses/<Operation>.json bodies,
# responses/<Operation>/<cursor|first>.json pages, and optional
# <Operation>.faults (one word per replay: error, garbage, a status number, or switch).

const SITE = "https://x.com/"

proc say(value: Any) {
  io.write_stdout(json.encode({ok: true, value})? + "\n")
  io.flush_stdout()
}

proc time_out() {
  io.write_stdout(json.encode({ok: false, error: "timed out", timed_out: true})? + "\n")
  io.flush_stdout()
}

proc spend(faults: Path) -> Result[Str, Error] {
  return "" if !faults.exists()
  let lines = faults.read_lines()?
  return "" if lines.is_empty()
  faults.write(lines[1..].join("\n"))
  lines[0]
}

cli main(control: Str, origin: Str) {
  exit 2 if control != "-" or origin != "https://x.com"
  let dir = fp"{io.stdin_line()?.trim()}"
  say(null)
  while true {
    let line = io.stdin_line()?
    exit 0 if line == ""
    let command = json.decode(line)?
    let op = json.get(command, ["op"], "").require(Str)? ?? ""
    let text = json.get(command, ["function"], "").require(Str)? ?? ""
    if op == "navigate" {
      let place = json.get(command, ["url"], "").require(Str)? ?? ""
      say(place)
    } else if op == "response" {
      let operation = (json.get(command, ["path"], "").require(Str)? ?? "")[1..]
      let queue = dir / "queue" / operation
      var delivered = false
      if queue.exists() {
        for entry in fs.children(queue)? {
          if entry.path.name.ends_with(".used") { continue }
          let content = entry.path.read_text()?
          entry.path.rename(to: fp"{entry.path}.used")?
          say(json.decode(content) ?? {})
          delivered = true
          break
        }
      }
      if !delivered {
        time_out()
      }
    } else if op == "evaluate" {
      var viewer = ""
      if (dir / "viewer").exists() { viewer = (dir / "viewer").read_text()?.trim() }
      if "async ({url, headers})" in text {
        let operation = text.split("\"operation\":\"")[1].split("\"")[0]
        let fault = spend(dir / f"{operation}.faults")?
        var status = 200
        var body = "{}"
        if fault == "error" { body = "{\"errors\":[{\"message\":\"Query: Unspecified\"}]}" } else if fault == "garbage" { body = "<html>" } else if fault == "switch" { viewer = "999" } else if fault != "" { status = fault.parse_int() ?? 200 } else {
          var key = "first"
          if "\"cursor\":\"" in text { key = text.split("\"cursor\":\"")[1].split("\"")[0] }
          if "\"screen_name\":\"" in text { key = text.split("\"screen_name\":\"")[1].split("\"")[0] }
          let keyed = dir / "responses" / operation / f"{key}.json"
          let plain = dir / "responses" / f"{operation}.json"
          body = if keyed.exists() { keyed.read_text()? } else if plain.exists() { plain.read_text()? } else { "{}" }
        }
        say({status, at: "2026-01-01T00:00:00.000Z", body, detail: null, remaining: null, reset: null, retry: null, viewer: if viewer == "" { null } else { viewer }})
      } else if "friendships/create" in text {
        let body = if (dir / "follow.json").exists() { (dir / "follow.json").read_text()? } else { "{}" }
        say({status: 200, body})
      } else if "twid" in text {
        let challenged = (dir / "challenge").exists()?
        say({viewer: if viewer == "" { null } else { viewer }, challenged})
      } else if "location.href" in text {
        var handle = ""
        if (dir / "handle").exists() { handle = (dir / "handle").read_text()?.trim() }
        say(SITE + handle)
      } else {
        say(null)
      }
    } else {
      say(null)
    }
  }
}
