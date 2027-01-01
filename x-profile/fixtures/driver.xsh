# Stands in for shadowdriver-tab and answers from saved X responses.
#
# Its first argument is "-", and the first line of input names a directory. OPERATION/KEY.json is a response body, where KEY is "first", a post
# id, a cursor of lower-case letters, or the SHA-256 of any other cursor. OPERATION/KEY.faults holds one word per line; each request spends one line
# before the body is served. viewer holds the signed-in account and requests logs every request
# and searches the time of each answered search.

const SITE = "https://x.com/"

type Answer = {status: Int, body: Str, at: Str}

proc say(value: Any) {
  io.write_stdout(json.encode({ok: true, value})? + "\n")
  io.flush_stdout()
}

proc time_out() {
  io.write_stdout(json.encode({ok: false, error: "timed out", timed_out: true})? + "\n")
  io.flush_stdout()
}

proc written(file: Path) -> Result[Str, Error] { time.format_ms(file.metadata()?.modified * 1000, "%Y-%m-%dT%H:%M:%S.000Z", utc: true) }

proc spend(faults: Path) -> Result[Str, Error] {
  return "" if !faults.exists()
  let lines = faults.read_lines()?
  return "" if lines.is_empty()
  faults.write(lines[1..].join("\n"))
  lines[0]
}

proc answer(dir: Path, operation: Str, key: Str) -> Result[Answer, Error] {
  let log = fs.open_file(dir / "requests", create: true)?
  log.write_at(log.size()?, f"{operation} {key}\n")
  let fault = spend(dir / operation / f"{key}.faults")?
  let now = time.format_ms(time.now(), "%Y-%m-%dT%H:%M:%S.000Z", utc: true)?
  let empty = "{}"
  if fault == "die" { exit 3 }
  if fault == "hang" { time.sleep(1m) }
  if fault == "challenge" { (dir / "challenge").write("") }
  if fault == "switch" { (dir / "viewer").write("999") }
  if fault == "error" { return Answer(status: 200, body: "{\"errors\":[{\"message\":\"Query: Unspecified\"}]}", at: now) }
  return Answer(status: 200, body: "<html>", at: now) when fault == "garbage"
  if fault == "strange" { return Answer(status: 200, body: "{\"data\":{\"user\":{\"result\":{\"timeline\":{\"timeline\":{\"instructions\":[{\"type\":\"TimelineSurprise\"}]}}}}}}", at: now) }
  if rx"^[0-9]+$".matches(fault) { return Answer(status: fault as Int, body: empty, at: now) }
  let file = dir / operation / f"{key}.json"
  return Answer(status: 404, body: empty, at: now) unless file.exists()
  Answer(status: 200, body: file.read_text()?, at: written(file)?)
}

pure key_of(variables: Any) -> Str {
  for name in ["focalTweetId", "cursor"] {
    if let Ok(value) = json.get(variables, [name], null).require(Str) { return if name == "cursor" and !rx"^[a-z]+$".matches(value) { bytes.from_text(value).sha256().hex() } else { value } }
  }
  "first"
}

cli main(control: Str, origin: Str, ...rest: List[Str]) {
  exit 2 if control != "-" or origin != "https://x.com"
  let dir = fp"{io.stdin_line()?.trim()}"
  var place = ""
  var page = 0
  var queue: List[Any] = []
  say(null)
  while true {
    let line = io.stdin_line()?
    exit 0 if line == ""
    let command = json.decode(line)?
    let op = json.get(command, ["op"])?.require(Str)?
    let text = json.get(command, ["function"], "").require(Str)?
    let viewer = (dir / "viewer").read_text()?.trim()
    if op == "navigate" {
      place = json.get(command, ["url"])?.require(Str)?[SITE.byte_len()..]
      page = 1
      queue = []
      say(SITE + place)
    } else if op == "response" {
      let operation = json.get(command, ["path"])?.require(Str)?[1..]
      let search = operation == "SearchTimeline"
      let focal = place.split("/")[-1]
      let key = if search { f"{place.split("since%3A")[1][..10]}-{page}" } else if operation == "TweetDetail" { focal } else { "first" }
      if search and !(dir / operation / f"{key}.json").exists() {
        time_out()
        continue
      }
      let found = answer(dir, operation, key)?
      let query = place.split("q=")[-1].split("&")[0]
      let url = f"{SITE}i/api/graphql/id/{operation}?variables=%7B%22rawQuery%22%3A%22{query}%22%7D"
      if search {
        page += 1
        let times = fs.open_file(dir / "searches", create: true)?
        times.write_at(times.size()?, f"{time.now()}\n")
      }
      say({url, status: found.status, headers: {"x-rate-limit-remaining": "40"}, body: found.body})
    } else if "graphql" in text {
      let input = rx"viewer\} = (\{.*\})".captures(text)
      let request = json.decode(input[1])?
      let operation = json.get(request, ["operation"])?.require(Str)?
      if viewer != json.get(request, ["viewer"])?.require(Str)? {
        say({status: 0, at: "", body: "", detail: "account", remaining: null, reset: null, retry: null, viewer})
        continue
      }
      let found = answer(dir, operation, key_of(json.get(request, ["variables"])?))?
      let after = (dir / "viewer").read_text()?.trim()
      say({status: found.status, at: found.at, body: found.body, detail: null, remaining: "40", reset: null, retry: null, viewer: after})
    } else if "twid" in text {
      say({viewer: if viewer == "" { null } else { viewer }, challenged: (dir / "challenge").exists()?})
    } else { say(null) }
  }
}
