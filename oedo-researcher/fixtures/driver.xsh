# Stands in for shadowdriver-tab and answers the Oedo researcher from saved responses.
#
# The first argument is "-" and the first line of input names a scenario directory.
# viewer holds the signed-in account, challenge marks a security checkpoint, page-text
# holds the visible page text, traffic/*.json holds scripted navigation responses with
# their request bodies, keyword-search/, profile-details/ and profile-posts/ hold saved
# GraphQL payloads by cursor key, post-scripts/ holds Relay web-info script payloads,
# and .faults files spend one line per request before the saved answer is served.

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
  if friendly == "PolarisProfileTaggedTabContentQuery" { return "profile-tagged" }
  if friendly == "PolarisKeywordSearchExplorePageRelayQuery" or friendly == "PolarisKeywordSearchExplorePageRelayPaginationQuery" { return "keyword-search" }
  if friendly == "PolarisProfilePageContentQuery" { return "profile-details" }
  "profile-posts"
}

proc query_answer(dir: Path, friendly: Str, variables: Any) -> Result[Map[Any], Error] {
  let operation = operation_dir(friendly)
  let key = key_of(variables)
  append_log(dir, f"query {friendly} {key}")?
  let fault = spend(dir / operation / f"{key}.faults")?
  if fault == "die" { exit 3 }
  if fault == "hang" { time.sleep(1m) }
  if rx"^[0-9]+(:[0-9]+)?$".matches(fault) {
    let pieces = fault.split(":")
    let status = pieces[0].parse_int() ?? 0
    let retry_text = if pieces.len() > 1 { pieces[1] } else { if status == 429 { "60" } else { "" } }
    var retry_value: Str? = null
    if retry_text != "" { retry_value = retry_text }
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

proc post_scripts(dir: Path, place: Str) -> Result[List[Any], Error] {
  let shortcode = rx"/$".replace(place.split("/p/")[1], with: "")
  let file = dir / "post-scripts" / f"{shortcode}.json"
  if !(file.exists()?) { return [] }
  let value = json.decode(file.read_text()?)?
  value.require(List[Any]) ?? []
}

proc traffic_kind(place: Str) -> Str {
  if place.starts_with("/explore/search/keyword/") { return "search" }
  if place == "/" or place.starts_with("/p/") or place.starts_with("/saved/") { return "" }
  if place.ends_with("/tagged/") { return "tagged" }
  "profile"
}

proc traffic_responses(dir: Path, place: Str) -> Result[List[Map[Any]], Error] {
  let kind = traffic_kind(place)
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
  let capture = if kind == "search" {
    dir / "capture" / "search.form"
  } else if kind == "tagged" {
    dir / "capture" / "tagged.form"
  } else {
    dir / "capture" / "profile.form"
  }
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
      say({status: 404, text: "", retryAfter: null})
    } else if "script[data-sjs]" in function {
      say(post_scripts(dir, place)?)
    } else if "exec(anchor.getAttribute" in function {
      say([])
    } else if "querySelector('a[href*=\"/p/\"],a[href*=\"/reel/\"]'))" in function {
      say(false)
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
