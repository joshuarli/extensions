##! Capture a page in a disposable Shadowdriver tab and publish a new archive.

use assemble
use repack
use polyglot

proc endpoint(backend: Str, session: Str, explicit: Str?) -> Result[Str, Error] {
  return explicit if explicit != null
  return "http://127.0.0.1:9222" if backend == "helium"
  let bctl = e"ONEFILE_BCTL" ?? "bctl"
  let up = process.capture(process.command_argv(bctl, [bctl, "up", session, "--profile", session], timeout: 120s))?
  guard up.status.ok else { fail f"The bctl session \"{session}\" is not available. Run `bctl doctor`." }
  let minted = process.capture(process.command_argv(bctl, [bctl, "cdp-url", session], timeout: 30s))?
  let value = minted.stdout.decode_lossy().trim()
  guard minted.status.ok and value != "" else { fail f"bctl could not mint a CDP URL for session \"{session}\"." }
  value
}

proc exchange(tab: ProcessHandle, message: Str) -> Result[Any, Error] {
  let line = bytes.from_text(message + "\n")
  var sent = 0
  while sent < line.len() {
    sent += tab.write_stdin(line.slice(sent), timeout: 5s)?
  }
  let response = tab.read_stdout_line(40 * 1024 * 1024, timeout: 40s)?
  guard response != null else { fail "The browser driver closed." }
  let reply = json.decode(response.utf8()?)?
  guard json.get(reply, ["ok"], false) == true else {
    let detail = json.get(reply, ["error"], null).require(Str) ?? "The browser command failed."
    fail detail
  }
  json.get(reply, ["value"], null)
}

proc close(tab: ProcessHandle) {
  # A signal can reap the driver before cleanup. Drain a live tab before cancellation.
  let _ = tab.close_stdin()
  let _ = tab.read_stdout(65536, timeout: 5s)
  tab.cancel()
}

proc capture(url: Str, origin: Str, control: Str) -> Result[assemble.Payload, Error] {
  guard !rx"[\r\n]".matches(control) else { fail "Invalid browser endpoint" }
  guard let driver = process.which("shadowdriver-tab") else { fail "Install shadowdriver-tab and place it on PATH." }
  let tab = process.spawn_duplex(process.command_argv(driver, [driver, "-", origin]), 120s)?
  defer { let _ = close(tab) }
  let _ = exchange(tab, control)?
  let landed = exchange(tab, json.encode({op: "navigate", url: url, paths: [], headers: []})?)?.require(Str)?
  guard net.parse_url(landed)?.origin == origin else { fail "Page changed origin during navigation." }
  let script = "async () => {\n" + repack.source("CAPTURE")? + "\nreturn await globalThis.onefileCapture('onefile-cli', Date.now());\n}"
  let result = exchange(tab, json.encode({op: "evaluate", function: script})?)?
  let observed = exchange(tab, json.encode({op: "evaluate", function: "() => location.href"})?)?.require(Str)?
  guard net.parse_url(observed)?.origin == origin else { fail "Page changed origin during capture." }
  result.require(assemble.Payload)?
}

pure basename(title: Str) -> Str {
  let clean = rx"""[<>:"/\\|?*\x00-\x1f]""".replace(title, with: "")
  let trimmed = rx"[. ]+$".replace(rx"\s+".replace(clean, with: " ").trim(), with: "")
  if trimmed == "" { "Untitled page" } else if trimmed.count_chars() > 180 { trimmed[..180].trim() } else { trimmed }
}

## Create the completed file exclusively, keeping the destination intact on collision.
export proc write(url: Str, backend: Str, values: Map[Str], portable: Bool) -> Result[Path, Error] {
  let session = values.get("session") ?? e"ONEFILE_SESSION" ?? "onefile"
  let explicit = if "cdp-url" in values { values["cdp-url"] } else { e"ONEFILE_CDP_URL" ?? null }
  let control = endpoint(backend, session, explicit)?
  guard let origin = net.parse_url(url)?.origin else { fail "Missing HTTP origin." }
  let payload = capture(url, origin, control)?
  let archive = assemble.build(payload, origin)?
  let content = polyglot.build(archive, repack.source("LOADER")?, portable)?
  let stamp = time.format_ms(payload.capturedAtMs, "%Y-%m-%d %H-%M-%S", utc: false)?
  let suffix = if portable { ".portable.html" } else { ".u.zip.html" }
  let root = e"DL_ROOT" ?? ""
  let setting = values.get("out") ?? e"ONEFILE_OUT" ?? ""
  let dir = if setting != "" { fp"{setting}" } else if root != "" { fp"{root}/onefile" } else { fp"{e"HOME"?}/.local/share/dl/onefile" }
  let out = path.absolute(dir)?
  out.mkdir(parents: true)?
  let path = out / f"{basename(payload.title)} ({stamp}){suffix}"
  let stage = fs.temp_sibling(path)?
  tempdir staging at stage {
    let file = staging / "archive"
    file.write(content)?
    file.hardlink(at: path)
  }
  let missing = archive.metadata.unresolved.len()
  if missing > 0 { eprint f"Saved with {missing} missing file(s); see archive metadata." }
  path
}
