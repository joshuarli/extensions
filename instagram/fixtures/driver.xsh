# Stands in for shadowdriver-tab and answers from saved Instagram responses.
#
# The first argument is "-" and the first line of input names a scenario directory.
# viewer holds the signed-in account, challenge marks a security checkpoint, page-text
# holds the visible page text, traffic/*.json holds scripted navigation responses with
# their request bodies (capture/*.form is the single-response fallback),
# profile-posts/ and profile-tagged/ hold saved GraphQL payloads by cursor key, and
# answer .faults files spend one line per request before the saved answer is served.
# A hold file stops one session answer: it is renamed to held until the test removes it.

const ORIGIN = "https://www.instagram.com"

proc say(value: Any) {
  io.write_stdout(json.encode({ok: true, value: value})? + "\n")
  io.flush_stdout()
}

proc time_out() {
  io.write_stdout(json.encode({ok: false, error: "timed out", timed_out: true})? + "\n")
  io.flush_stdout()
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
  let held = dir / "held"
  if (dir / "hold").exists()? {
    (dir / "hold").rename(to: held)?
    while held.exists()? { time.sleep(20ms) }
  }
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

proc traffic_responses(dir: Path, place: Str) -> Result[List[Map[Any]], Error] {
  let kind = if place.ends_with("/tagged/") { "tagged" } else if place != "/" and !place.starts_with("/p/") and !place.starts_with("/saved/") { "profile" } else { "" }
  if kind == "" { return [] }
  let traffic_file = dir / "traffic" / f"{kind}.json"
  var out: List[Map[Any]] = []
  if traffic_file.exists()? {
    let decoded = json.decode(traffic_file.read_text()?)
    if decoded is Err(_) { return out }
    let list_result = (decoded ?? null).require(List[Any])
    if list_result is Err(_) { return out }
    for item in list_result? {
      let map_result = item.require(Map[Any])
      if map_result is Err(_) { continue }
      let record = map_result?
      let path_value = match json.get(record, ["path"], "/api/graphql").require(Str) {
        Ok(found) => found
        Err(_) => "/api/graphql"
      }
      let status_value = match json.get(record, ["status"], 200).require(Int) {
        Ok(found) => found
        Err(_) => 200
      }
      let request_body = match json.get(record, ["request_body"], null).require(Str) {
        Ok(found) => found
        Err(_) => null
      }
      let body = match json.get(record, ["body"], "").require(Str) {
        Ok(found) => found
        Err(_) => ""
      }
      let entry: Map[Any] = {
        path: path_value,
        status: status_value,
        request_body: request_body,
        body: body,
        headers: json.get(record, ["headers"], {}),
      }
      out += [entry]
    }
    return out
  }
  let capture = if kind == "tagged" { dir / "capture" / "tagged.form" } else { dir / "capture" / "profile.form" }
  if capture.exists()? {
    let entry: Map[Any] = {path: "/api/graphql", status: 200, request_body: capture.read_text()?.trim(), body: "", headers: {}}
    out += [entry]
  }
  out
}

cli main(control: Str, origin: Str) {
  exit 2 if control != "-" or origin != ORIGIN
  let dir = fp"{io.stdin_line()?.trim()}"
  var place = "/"
  var response_queue: List[Map[Any]] = []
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
      var recorded: List[Str] = []
      for item in json.get(command, ["paths"], []).require(List[Any]) ?? [] {
        let found = item.require(Str)
        if found is Ok(_) { recorded += [found?] }
      }
      response_queue = if "/api/graphql" in recorded { traffic_responses(dir, place)? } else { [] }
      append_log(dir, f"navigate {place}")?
      say(page_url(dir, place)?)
    } else if op == "response" {
      let wanted = json.get(command, ["path"])?.require(Str)?
      let with_request_body = json.get(command, ["request_body"], false) == true
      var matched: Int? = null
      for index in range(response_queue.len()) {
        if matched == null {
          let entry_path = match json.get(response_queue[index], ["path"], "").require(Str) {
            Ok(found) => found
            Err(_) => ""
          }
          if entry_path == wanted { matched = index }
        }
      }
      if matched == null {
        time_out()
      } else {
        let index_value = matched ?? 0
        let entry = response_queue[index_value]
        var remaining: List[Map[Any]] = []
        for index in range(response_queue.len()) {
          if index != index_value { remaining += [response_queue[index]] }
        }
        response_queue = remaining
        var selected: Map[Any] = {}
        let entry_headers: Any = json.get(entry, ["headers"], null)
        for item in json.get(command, ["headers"], []).require(List[Any]) ?? [] {
          let name_result = item.require(Str)
          if name_result is Ok(_) {
            let name = name_result?
            let value = json.get(entry_headers, [name], null)
            if value != null { selected[name] = value }
          }
        }
        var out: Map[Any] = {
          url: ORIGIN + wanted,
          status: json.get(entry, ["status"], 200),
          headers: selected,
          body: json.get(entry, ["body"], ""),
        }
        if with_request_body { out["request_body"] = json.get(entry, ["request_body"], null) }
        say(out)
      }
    } else if "current_user" in function or "ds_user_id" in function {
      say(session_answer(dir, place)?)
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
