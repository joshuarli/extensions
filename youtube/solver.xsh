##! Solve the JavaScript challenges in stream addresses with Node and yt-dlp's EJS scripts.

use formats

type Script = {file: Str, sha256: Str}
const RELEASE = "https://github.com/yt-dlp/ejs/releases/download/0.9.0"
const LIBRARY = Script(file: "yt.solver.lib.min.js", sha256: "e6fe4b2737342acc9d89fa5f92d396327f70e4eb440502559dd10698db4eeb92")
const CORE = Script(file: "yt.solver.core.min.js", sha256: "0d53402acfb7633a0cef0f7721a4c6afcaf535e69b9929b3735cd91d86b4d304")

type Answer = {type: Str, data: Map[Str]?, error: Str?}

proc script(source: Script) -> Result[Str, Error] {
  let base = env.get_or("XDG_CACHE_HOME", "")?
  let cache = if base == "" { fp"{env.get("HOME")?}/.cache" } else { fp"{base}" }
  let file = cache / "dl/ejs-0.9.0" / source.file
  if file.exists()? and hash.sha256(file)?.hex() == source.sha256 { return file.read_text() }
  let response = net.request({method: "GET", url: f"{RELEASE}/{source.file}", timeout: 30s, redirects: 5, fail_status: true})?
  fail f"{source.file} does not match its pinned checksum." if hash.sha256(response.body).hex() != source.sha256
  file.parent().mkdir(parents: true)?
  file.write_atomic(response.body)
  file.read_text()
}

# Node runs downloaded player code, so it gets no file, network or process access.
proc run_js(source: Str) -> Result[Str, Error] {
  let done = process.capture(process.command_argv("node", ["node", "--permission", "-"], stdin: bytes.from_text(source), timeout: 60s)) ?? { |e|
    fail f"This video needs Node to solve YouTube's JavaScript challenge: {e.message}"
  }
  fail f"Node could not solve YouTube's JavaScript challenge: {done.stderr.decode_lossy().trim()}" if !done.status.ok
  done.stdout.decode_lossy()
}

pure challenge(address: Str) -> Str {
  let parts = rx"[?&]n=([^&]+)".captures(address)
  if parts.is_empty() { "" } else { parts[1] }
}

pure escaped(value: Str) -> Str { value.replace("%", with: "%25").replace("+", with: "%2B").replace("/", with: "%2F").replace("=", with: "%3D").replace("&", with: "%26") }

pure answer(row: Answer, question: Str) -> Result[Str, Error] {
  fail f"YouTube's JavaScript challenge was not solved: {row.error ?? "no answer"}" if row.type != "result"
  let values = row.data ?? {}
  fail "YouTube's JavaScript challenge was not solved: no answer" if question not in values
  values[question]
}

type Output = {type: Str, responses: List[Answer]?, error: Str?}

## Put solved challenges into the formats' addresses.
export pure solved(rows: List[formats.Format], raw: Any) -> Result[List[formats.Format], Error] {
  let output = raw.require(Output)?
  let answers = output.responses ?? []
  fail f"YouTube's JavaScript challenge was not solved: {output.error ?? "unexpected answer"}" if output.type == "error" or answers.len() != 2
  var unlocked: List[formats.Format] = []
  for row in rows {
    var next = row
    var address = formats.address(row)
    let throttle = challenge(address)
    if throttle != "" { address = rx"([?&]n=)[^&]+".replace(address, with: r"""${1}""" + answer(answers[0], throttle)?) }
    let signature = formats.cipher(row, "s")
    if signature != "" { address += f"&{formats.cipher(row, "sp")}={escaped(answer(answers[1], signature)?)}" }
    next.url = address
    unlocked += [next]
  }
  unlocked
}

## Return the formats with addresses that YouTube's media servers accept.
export proc unlock(rows: List[formats.Format], player_code: Str) -> Result[List[formats.Format], Error] {
  let throttles = [challenge(formats.address(row)) for row in rows]
  let signatures = [formats.cipher(row, "s") for row in rows]
  let input = {type: "player", player: player_code, output_preprocessed: false, requests: [{type: "n", challenges: [value for value in throttles if value != ""]}, {type: "sig", challenges: [value for value in signatures if value != ""]}]}
  let glue = "function require(name) { return (lib?.lib ?? lib)[name]; }"
  let source = [script(LIBRARY)?, glue, script(CORE)?, f"console.log(JSON.stringify(jsc.default({json.encode(input)?})));"].join("\n")
  solved(rows, json.decode(run_js(source)?)?)
}
