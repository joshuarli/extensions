# Stands in for shadowdriver-tab. The first input line names a scenario directory holding:
# session.json, conversations.json (or conversations-<offset>.json), records/<id>.json
# bodies, and media/<file-id>.bin bytes.

const SITE = "https://chatgpt.com"

proc say(value: Any) {
  io.write_stdout(json.encode({ok: true, value})? + "\n")
  io.flush_stdout()
}

proc body_of(file: Path) -> Result[Str, Error] {
  if file.exists() { return file.read_text() }
  "{}"
}

cli main(control: Str, origin: Str) {
  exit 2 if control != "-" or origin != "https://chatgpt.com"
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
    } else if op == "evaluate" {
      if "toBase64" in text {
        let path = text.split("\"path\":\"")[1].split("\"")[0]
        let id = if path.starts_with("/backend-api/files/") {
          path.split("/backend-api/files/")[1].split("/")[0]
        } else if path.starts_with("/backend-api/estuary/content") {
          path.split("id=")[1].split("&")[0]
        } else { "" }
        let file = dir / "media" / f"{id}.bin"
        if id != "" and file.exists() {
          say({ok: true, status: 200, bytes: file.read_bytes()?.base64(), body: ""})
        } else {
          say({ok: false, status: 404, bytes: null, body: "missing"})
        }
      } else {
        let path = text.split("\"path\":\"")[1].split("\"")[0]
        var body = "{}"
        if path == "/api/auth/session" {
          body = body_of(dir / "session.json")?
        } else if path.starts_with("/backend-api/conversations?") {
          let offset = path.split("offset=")[1].split("&")[0]
          let keyed = dir / f"conversations-{offset}.json"
          body = body_of(if keyed.exists() { keyed } else { dir / "conversations.json" })?
        } else if path.starts_with("/backend-api/conversation/") {
          let id = path.split("/backend-api/conversation/")[1]
          body = body_of(dir / "records" / f"{id}.json")?
        }
        say({status: 200, body})
      }
    } else {
      say(null)
    }
  }
}
