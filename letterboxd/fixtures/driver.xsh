# Stands in for shadowdriver-tab and answers from a scenario directory.
#
# The first stdin line names the directory. fetch/<sha-256 of URL>.json holds a fetch response; a
# sibling .faults file holds one JSON spec per line spent before the base file. navigate/ entries
# configure navigations, page.faults overrides page snapshots, and requests logs commands.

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

proc pop_fault(path: Path) -> Result[Map[Any]?, Error] {
  if !path.exists()? { return null }
  let lines = path.read_lines()?
  if lines.is_empty() { return null }
  let first = lines[0]
  let rest = lines[1..]
  path.write(if rest.is_empty() { "" } else { rest.join("\n") + "\n" })?
  let decoded = json.decode(first)?
  Ok(decoded.require(Map[Any])?)
}

proc spec_for(dir: Path, folder: Str, key: Str) -> Result[Map[Any]?, Error] {
  let fault = pop_fault(dir / folder / f"{key}.faults")?
  if fault != null { return fault }
  let base = dir / folder / f"{key}.json"
  if !base.exists()? { return null }
  let decoded = json.read(base)?
  Ok(decoded.require(Map[Any])?)
}

proc text_of(dir: Path, spec: Map[Any]) -> Result[Str, Error] {
  let file = json.get(spec, ["textFile"], null).require(Str?) ?? null
  if let name = file {
    let path = if name.starts_with("/") { fp"{name}" } else { dir / name }
    return Ok(if path.exists()? { path.read_text()? } else { "" })
  }
  let html = json.get(spec, ["html"], null).require(Str?) ?? null
  if let found = html { return Ok(found) }
  Ok(json.get(spec, ["text"], "").require(Str) ?? "")
}

proc has_route(dir: Path, folder: Str, key: Str) -> Result[Bool, Error] {
  Ok((dir / folder / f"{key}.faults").exists()? or (dir / folder / f"{key}.json").exists()?)
}

proc read_route(dir: Path, folder: Str, key: Str) -> Result[Map[Any], Error] {
  let fault = pop_fault(dir / folder / f"{key}.faults")?
  if let value = fault { return Ok(value) }
  let base = dir / folder / f"{key}.json"
  let decoded = json.read(base)?
  decoded.require(Map[Any])
}

proc fetch_spec(dir: Path, url: Str, folder: Str, key: Str) -> Result[Map[Any], Error] {
  if has_route(dir, folder, key)? { return read_route(dir, folder, key)? }
  if let query = url.find("?") {
    let stripped = url.byte_slice(0, query)
    let alternate = sha(stripped)
    if alternate != key and has_route(dir, folder, alternate)? {
      return read_route(dir, folder, alternate)?
    }
  }
  let missing: Map[Any] = {status: 404, url: url, cfMitigated: null, text: ""}
  Ok(missing)
}

pure string_field(spec: Map[Any], key: Str, fallback: Str) -> Str {
  json.get(spec, [key], fallback).require(Str) ?? fallback
}

pure optional_string(spec: Map[Any], key: Str) -> Str? {
  json.get(spec, [key], null).require(Str?) ?? null
}

pure int_field(spec: Map[Any], key: Str, fallback: Int) -> Int {
  json.get(spec, [key], fallback).require(Int) ?? fallback
}

pure bool_field(spec: Map[Any], key: Str) -> Bool {
  json.get(spec, [key], false) == true
}

cli main(control: Str, origin: Str) {
  exit 2 if control != "-" or origin != ORIGIN
  let endpoint = io.stdin_line()?.trim() ?? ""
  exit 2 if endpoint == ""
  let scenario = e"LETTERBOXD_TEST_SCENARIO" ?? ""
  let dir = fp"{scenario}"
  var current: Map[Any] = {url: ORIGIN + "/", title: "", html: "", status: 200}
  say(null)
  while true {
    let line = io.stdin_line()?
    exit 0 if line == ""
    let command = json.decode(line)?
    let op = json.get(command, ["op"])?.require(Str)?
    if op == "navigate" {
      let url = json.get(command, ["url"])?.require(Str)?
      log_line(dir, f"navigate {url}")?
      let empty: Map[Any] = {}
      let spec = spec_for(dir, "navigate", sha(url))? ?? empty
      if bool_field(spec, "hang") { time.sleep(1m) }
      if let error = optional_string(spec, "error") {
        refuse(error)
        continue
      }
      let final_url = string_field(spec, "url", url)
      let status = int_field(spec, "status", 200)
      let title = string_field(spec, "title", "Letterboxd")
      let body = text_of(dir, spec)?
      current = {url: final_url, title, html: body, status}
      say(final_url)
    } else if op == "evaluate" {
      let function_code = json.get(command, ["function"])?.require(Str)?
      if "const input = " in function_code {
        let start_mark = "const input = "
        let start = (function_code.find(start_mark) ?? 0) + start_mark.byte_len()
        let end = function_code.find("\n", start) ?? function_code.byte_len()
        let input = json.decode(function_code.byte_slice(start, end - start))?.require(Map[Any])?
        let urls = json.get(input, ["urls"], null).require(List[Any])?
        var responses: List[Any] = []
        var failed: Str? = null
        for url_value in urls {
          let url = url_value.require(Str)?
          log_line(dir, f"fetch {url}")?
          let spec = fetch_spec(dir, url, "fetch", sha(url))?
          if bool_field(spec, "hang") { time.sleep(1m) }
          if let error = optional_string(spec, "error") {
            failed = error
            break
          }
          let body = text_of(dir, spec)?
          responses += [{
            status: int_field(spec, "status", 200),
            url: string_field(spec, "url", url),
            cfMitigated: optional_string(spec, "cfMitigated"),
            text: body,
          }]
        }
        if let error = failed {
          refuse(error)
        } else {
          say(responses)
        }
      } else if "document.documentElement" in function_code {
        log_line(dir, "page")?
        let fault = pop_fault(dir / "page.faults")?
        if let value = fault { say(value) } else { say(current) }
      } else {
        say(null)
      }
    } else if op == "response" {
      say(null)
    } else {
      refuse("unknown op")
    }
  }
}
