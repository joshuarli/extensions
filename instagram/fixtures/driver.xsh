# Stands in for shadowdriver-tab and answers from saved Instagram responses.
#
# The first argument is "-" and the first line of input names a scenario directory.
# viewer holds the signed-in account, challenge marks a security checkpoint, page-text
# holds the visible page text, capture/*.form holds the GraphQL request body,
# profile-posts/ and profile-tagged/ hold saved GraphQL payloads by cursor key, and
# answer .faults files spend one line per request before the saved answer is served.

const ORIGIN = "https://www.instagram.com"

proc say(value: Any) {
  io.write_stdout(json.encode({ok: true, value: value})? + "\n")
  io.flush_stdout()
}

proc time_out() {
  io.write_stdout(json.encode({ok: false, error: "timed out", timed_out: true})? + "\n")
  io.flush_stdout()
}

proc read_file(path: Path) -> Result[Str, Error] {
  if !(path.exists()?) { return "" }
  path.read_text()?
}

proc append_log(dir: Path, line: Str) -> Result[Unit, Error] {
  let path = dir / "requests"
  let file = fs.open_file(path, create: true)?
  let size = file.size()?
  file.write_at(size, line + "\n")?
  file.close()
  Ok(())
}

proc spend(faults: Path) -> Result[Str, Error] {
  if !(faults.exists()?) { return "" }
  let lines = faults.read_lines()?
  if lines.is_empty() { return "" }
  faults.write(lines[1..].join("\n"))
  lines[0]
}

pure key_of(variables: Any) -> Str {
  let found = json.get(variables, ["after"], null).require(Str)
  if found is Ok(_) {
    let cursor = found?
    if cursor == "" { return "first" }
    if rx"^[A-Za-z0-9_-]+$".matches(cursor) { return cursor }
    return bytes.from_text(cursor).sha256().hex()
  }
  "first"
}

pure operation_dir(friendly: Str) -> Str {
  if friendly == "PolarisProfileTaggedTabContentQuery" { "profile-tagged" } else { "profile-posts" }
}

proc query_answer(dir: Path, friendly: Str, variables: Any) -> Result[Map[Any], Error] {
  let operation = operation_dir(friendly)
  let key = key_of(variables)
  append_log(dir, f"query {friendly} {key}")?
  let fault = spend(dir / operation / f"{key}.faults")?
  if fault == "die" { exit 3 }
  if fault == "hang" { time.sleep(1m) }
  if rx"^[0-9]+$".matches(fault) {
    let status = fault.parse_int() ?? 0
    let retry_value: Str? = if status == 429 { "60" } else { null }
    let out: Map[Any] = {status: status, text: null, retryAfter: retry_value}
    return out
  }
  if fault == "garbage" {
    let out: Map[Any] = {status: 200, text: "<html>", retryAfter: null}
    return out
  }
  if fault == "error" {
    let body = json.encode({status: 500, data: {}, errors: [{message: "Query: Unspecified"}], errorSummary: null})?
    let out: Map[Any] = {status: 200, text: body, retryAfter: null}
    return out
  }
  if fault == "strange" {
    let body = json.encode({status: 200, data: {}, errors: [], errorSummary: null})?
    let out: Map[Any] = {status: 200, text: body, retryAfter: null}
    return out
  }
  if fault == "429" {
    let out: Map[Any] = {status: 429, text: null, retryAfter: "60"}
    return out
  }
  let file = dir / operation / f"{key}.json"
  if !(file.exists()?) {
    let out: Map[Any] = {status: 404, text: null, retryAfter: null}
    return out
  }
  let payload = json.decode(file.read_text()?) ?? {}
  if payload == null {
    let out: Map[Any] = {status: 500, text: null, retryAfter: null}
    return out
  }
  let wrapped = json.encode({
    status: 200,
    data: json.get(payload, ["data"], null),
    errors: json.get(payload, ["errors"], []),
    errorSummary: json.get(payload, ["errorSummary"], null),
  })?
  let out: Map[Any] = {status: 200, text: wrapped, retryAfter: null}
  out
}

proc fetch_answer(dir: Path, request: Any) -> Result[Map[Any], Error] {
  let url = json.get(request, ["url"], "").require(Str)
  let target = url? ?? ""
  if "/friendships/" in target {
    let equals = target.find("max_id=")
    var key = "first"
    if equals != null {
      let cursor = target[(equals ?? 0) + 7..].split("&")[0].percent_decode()?
      key = if rx"^[A-Za-z0-9_-]+$".matches(cursor) { cursor } else { bytes.from_text(cursor).sha256().hex() }
    }
    append_log(dir, f"fetch following {key}")?
    let fault = spend(dir / "following" / f"{key}.faults")?
    if fault == "die" { exit 3 }
    if rx"^[0-9]+$".matches(fault) {
      let status = fault.parse_int() ?? 0
      let retry_value: Str? = if status == 429 { "60" } else { null }
      let out: Map[Any] = {status: status, text: "", retryAfter: retry_value}
      return out
    }
    if fault == "garbage" {
      let out: Map[Any] = {status: 200, text: "<html>", retryAfter: null}
      return out
    }
    let file = dir / "following" / f"{key}.json"
    let body = if file.exists()? { file.read_text()? } else { "" }
    let status = if (file.exists()?) { 200 } else { 404 }
    let out: Map[Any] = {status: status, text: body, retryAfter: null}
    return out
  }
  if "/api/v1/media/" in target {
    let after = target.split("/api/v1/media/")[1]
    let id = after.split("/info")[0]
    append_log(dir, f"fetch media-info {id}")?
    let fault = spend(dir / "media-info" / f"{id}.faults")?
    if fault == "die" { exit 3 }
    if rx"^[0-9]+$".matches(fault) {
      let status = fault.parse_int() ?? 0
      let retry_value: Str? = if status == 429 { "60" } else { null }
      let out: Map[Any] = {status: status, text: "", retryAfter: retry_value}
      return out
    }
    if fault == "garbage" {
      let out: Map[Any] = {status: 200, text: "<html>", retryAfter: null}
      return out
    }
    let file = dir / "media-info" / f"{id}.json"
    let body = if file.exists()? { file.read_text()? } else { "" }
    let status = if (file.exists()?) { 200 } else { 404 }
    let out: Map[Any] = {status: status, text: body, retryAfter: null}
    return out
  }
  if "web_profile_info" in target {
    let username = target.split("username=")[1].split("&")[0].percent_decode()?
    append_log(dir, f"fetch profile-info {username}")?
    let file = dir / "profile-info" / f"{username}.json"
    let body = if file.exists()? { file.read_text()? } else { "" }
    let status = if (file.exists()?) { 200 } else { 404 }
    let out: Map[Any] = {status: status, text: body, retryAfter: null}
    return out
  }
  append_log(dir, f"fetch other {target}")?
  let out: Map[Any] = {status: 404, text: "", retryAfter: null}
  out
}

proc page_url(dir: Path, place: Str) -> Result[Str, Error] {
  let override = dir / "page-url"
  if override.exists()? { return ORIGIN + override.read_text()?.trim() }
  ORIGIN + place
}

proc page_text(dir: Path) -> Result[Str, Error] {
  let file = dir / "page-text"
  if file.exists()? { return file.read_text()? }
  ""
}

proc session_answer(dir: Path, place: Str) -> Result[Map[Any], Error] {
  var viewer = ""
  let viewer_file = dir / "viewer"
  if viewer_file.exists()? { viewer = viewer_file.read_text()?.trim() }
  let challenged = (dir / "challenge").exists()?
  let text = page_text(dir)?
  let url = page_url(dir, place)?
  let out: Map[Any] = {
    accountId: if viewer == "" { null } else { viewer },
    signedIn: viewer != "",
    challenged: challenged,
    url: url,
    text: text,
  }
  out
}

proc saved_codes(dir: Path) -> Result[List[Any], Error] {
  let file = dir / "saved" / "codes.txt"
  if !(file.exists()?) { return [] }
  [line.trim() for line in file.read_lines()? if line.trim() != ""]
}

proc post_scripts(dir: Path, place: Str) -> Result[List[Any], Error] {
  let shortcode = rx"/$".replace(place.split("/p/")[1], with: "")
  let file = dir / "post-scripts" / f"{shortcode}.json"
  if !(file.exists()?) { return [] }
  let value = json.decode(file.read_text()?)?
  value.require(List[Any]) ?? []
}

proc captured_bodies(dir: Path, place: Str) -> Result[List[Any], Error] {
  let file = if place.ends_with("/tagged/") { dir / "capture" / "tagged.form" } else { dir / "capture" / "profile.form" }
  if !(file.exists()?) { return [] }
  let body = file.read_text()?.trim()
  let out: List[Any] = [{url: ORIGIN + "/api/graphql", body: body}]
  out
}

cli main(control: Str, origin: Str) {
  exit 2 if control != "-" or origin != ORIGIN
  let dir = fp"{io.stdin_line()?.trim()}"
  var place = "/"
  var captured: List[Any] = []
  var triggered = false
  say(null)
  while true {
    let line = io.stdin_line()?
    exit 0 if line == ""
    let command = json.decode(line)?
    let op = json.get(command, ["op"])?.require(Str)?
    let function = json.get(command, ["function"], "").require(Str) ?? ""
    if op == "navigate" {
      let url = json.get(command, ["url"])?.require(Str)?
      place = url[ORIGIN.byte_len()..]
      captured = []
      triggered = false
      append_log(dir, f"navigate {place}")?
      say(page_url(dir, place)?)
    } else if op == "response" {
      time_out()
    } else if "current_user" in function or "ds_user_id" in function {
      say(session_answer(dir, place)?)
    } else if "OriginalXHR" in function {
      say(true)
    } else if "__igTrigger" in function {
      triggered = true
      captured = captured_bodies(dir, place)?
      say(true)
    } else if "__igCapture" in function {
      let out = if triggered { captured } else { [] }
      say(out)
    } else if "fb_api_req_friendly_name" in function {
      let found = rx"const input = (\{.*\});".captures(function)
      if found.len() < 2 { say({status: 0, text: null, retryAfter: null}); continue }
      let input = json.decode(found[1]) ?? {}
      let friendly = json.get(input, ["friendly"], "").require(Str) ?? "PolarisProfilePostsQuery"
      let variables = json.get(input, ["variables"], null)
      say(query_answer(dir, friendly, variables)?)
    } else if "retry-after" in function and "credentials" in function {
      let found = rx"const request = (\{.*\});".captures(function)
      if found.len() < 2 { say({status: 0, text: "", retryAfter: null}); continue }
      let request = json.decode(found[1]) ?? {}
      say(fetch_answer(dir, request)?)
    } else if "script[data-sjs]" in function {
      say(post_scripts(dir, place)?)
    } else if "exec(anchor.getAttribute" in function {
      say(saved_codes(dir)?)
    } else if "querySelector('a[href*=\"/p/\"],a[href*=\"/reel/\"]'))" in function {
      let codes = saved_codes(dir)?
      say(!codes.is_empty())
    } else if "document.body.innerText" in function {
      say(page_text(dir)?)
    } else if "location.href" in function {
      say(page_url(dir, place)?)
    } else if "scrollTo" in function {
      say(true)
    } else {
      say(null)
    }
  }
}
