# Stands in for shadowdriver-tab and returns recorded page.js records from a scenario directory.

const ORIGIN = "https://letterboxd.com"

proc say(value: Any) {
  io.write_stdout(json.encode({ok: true, value})? + "\n")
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

pure sha(url: Str) -> Str { bytes.from_text(url).sha256().hex() }

proc pop_fault(path: Path) -> Result[Str?, Error] {
  if !path.exists()? { return null }
  let lines = path.read_lines()?
  if lines.is_empty() { return null }
  let first = lines[0]
  let rest = lines[1..]
  path.write(if rest.is_empty() { "" } else { rest.join("\n") + "\n" })?
  first
}

proc read_record(dir: Path, folder: Str, key: Str, fallback: Map[Any]) -> Result[Any, Error] {
  let folder_path = dir / folder
  let fault_path = folder_path / f"{key}.faults"
  let spent = pop_fault(fault_path)?
  if let fault = spent { return json.decode(fault)? }
  let base = folder_path / f"{key}.json"
  if base.exists()? { return json.read(base)? }
  fallback
}

proc base_no_query(url: Str) -> Str {
  if let at = url.find("?") { url.byte_slice(0, at) } else { url }
}

proc film_result(url: Str, spec: Any) -> Map[Any] {
  let record: Map[Any] = match spec.require(Map[Any]) {
    Ok(found) => found
    Err(_) => {}
  }
  let kind = json.get(record, ["kind"], "ok").require(Str) ?? "ok"
  let film = json.get(record, ["film"], null)
  let message = json.get(record, ["error"], null).require(Str?) ?? null
  let challenge = json.get(record, ["challengeUrl"], null).require(Str?) ?? null
  var out: Map[Any] = {}
  out = out.set("url", url)
  out = out.set("kind", kind)
  out = out.set("film", film)
  out = out.set("error", if kind == "ok" { null } else { message ?? f"Letterboxd failed to read {url}" })
  out = out.set("challengeUrl", if kind == "challenge" { challenge ?? url } else { null })
  out
}

proc watched_result(url: Str, spec: Any) -> Map[Any] {
  let record: Map[Any] = match spec.require(Map[Any]) {
    Ok(found) => found
    Err(_) => {}
  }
  let kind = json.get(record, ["kind"], "ok").require(Str) ?? "ok"
  let page = json.get(record, ["page"], null)
  let message = json.get(record, ["error"], null).require(Str?) ?? null
  let challenge = json.get(record, ["challengeUrl"], null).require(Str?) ?? null
  var out: Map[Any] = {}
  out = out.set("url", url)
  out = out.set("kind", kind)
  out = out.set("page", page)
  out = out.set("error", if kind == "ok" { null } else { message ?? f"Letterboxd failed to read {url}" })
  out = out.set("challengeUrl", if kind == "challenge" { challenge ?? url } else { null })
  out
}

proc index_result(url: Str, spec: Any) -> Map[Any] {
  let record: Map[Any] = match spec.require(Map[Any]) {
    Ok(found) => found
    Err(_) => {}
  }
  let kind = json.get(record, ["kind"], "ok").require(Str) ?? "ok"
  let page = json.get(record, ["page"], null)
  let message = json.get(record, ["error"], null).require(Str?) ?? null
  let challenge = json.get(record, ["challengeUrl"], null).require(Str?) ?? null
  var out: Map[Any] = {}
  out = out.set("url", url)
  out = out.set("kind", kind)
  out = out.set("page", page)
  out = out.set("error", if kind == "ok" { null } else { message ?? f"Letterboxd failed to read {url}" })
  out = out.set("challengeUrl", if kind == "challenge" { challenge ?? url } else { null })
  out
}

proc missing_film(url: Str) -> Map[Any] {
  film_result(url, {kind: "error", error: f"Letterboxd returned HTTP 404 for {url}", film: null})
}

proc missing_index(url: Str) -> Map[Any] {
  index_result(url, {kind: "error", error: f"Letterboxd returned HTTP 404 for {url}", page: null})
}

proc handle_page(dir: Path, input: Map[Any]) -> Result[Any, Error] {
  let op = json.get(input, ["op"], "").require(Str) ?? ""
  if op == "films" or op == "index" or op == "watched" {
    let urls_value = json.get(input, ["targets"], []).require(List[Any])?
    var results: List[Any] = []
    var labels: List[Str] = []
    for value in urls_value {
      let url = value.require(Str)?
      labels += [url]
      if op == "films" {
        log_line(dir, f"film {url}")?
        let key = sha(url)
        let fallback = missing_film(url)
        let spec = read_record(dir, "films", key, fallback)?
        if json.get(spec, ["hang"], false) == true { time.sleep(1m) }
        results += [film_result(url, spec)]
      } else if op == "index" {
        log_line(dir, f"index {url}")?
        let key = sha(base_no_query(url))
        let fallback = missing_index(url)
        let spec = read_record(dir, "index", key, fallback)?
        results += [index_result(url, spec)]
      } else {
        log_line(dir, f"watched-page {url}")?
        let key = sha(url)
        let fallback = watched_result(url, {kind: "error", error: f"Letterboxd returned HTTP 404 for {url}", page: null})
        let spec = read_record(dir, "watched", key, fallback)?
        results += [watched_result(url, spec)]
      }
    }
    let joined = labels.join(" ")
    log_line(dir, f"{op} {joined}")?
    return Ok(results)
  }
  if op == "challenge" {
    let url = json.get(input, ["url"], "").require(Str) ?? ""
    log_line(dir, f"check {url}")?
    let clear = if (dir / "challenge.json").exists()? {
      json.get(json.read(dir / "challenge.json")?, ["clear"], true) == true
    } else {
      true
    }
    return Ok({clear})
  }
  return Err(error.failure(f"unsupported page operation: {op}"))
}

proc evaluate_page(dir: Path, function_code: Str) -> Result[Any, Error] {
  let marker = "const input = "
  let found = function_code.find(marker)
  if found == null { return Err(error.failure("expected a page.js request")) }
  let start = (found ?? 0) + marker.byte_len()
  let end = function_code.find("\n", start) ?? function_code.byte_len()
  let input = json.decode(function_code.byte_slice(start, end - start))?.require(Map[Any])?
  handle_page(dir, input)
}

cli main(control: Str, origin: Str) {
  exit 2 if control != "-" or origin != ORIGIN
  let endpoint = io.stdin_line()?.trim() ?? ""
  exit 2 if endpoint == ""
  let scenario = e"LETTERBOXD_TEST_SCENARIO" ?? ""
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
      match evaluate_page(dir, function_code) {
        Ok(value) => say(value)
        Err(error) => refuse(error.message)
      }
    } else if op == "show" {
      let url = json.get(command, ["url"], "").require(Str) ?? ""
      log_line(dir, f"show {url}")?
      say(null)
    } else if op == "hide" {
      log_line(dir, "hide")?
      say(null)
    } else if op == "response" {
      say(null)
    } else {
      refuse("unknown op")
    }
  }
}
