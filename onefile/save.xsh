##! Capture a page in a disposable Shadowdriver tab and publish a new archive.

use assemble
use repack
use polyglot
use shadowdriver

proc call(tab: ProcessHandle, command: Map[Any]) -> Result[Any, Error] {
  shadowdriver.answer(shadowdriver.send(tab, command, 30000)?)
}

proc capture(url: Str, origin: Str, control: Str) -> Result[assemble.Payload, Error] {
  let pending = shadowdriver.start(shadowdriver.executable("ONEFILE")?, control, [origin])?
  let tab = pending.handle
  defer { let _ = shadowdriver.close(tab) }
  let _ = shadowdriver.answer(pending)?
  let landed = call(tab, {op: "navigate", url: url, paths: [], headers: []})?.require(Str)?
  guard net.parse_url(landed)?.origin == origin else { fail "Page changed origin during navigation." }
  let script = "async () => {\n" + repack.source("CAPTURE")? + "\nreturn await globalThis.onefileCapture('onefile-cli', Date.now());\n}"
  let result = call(tab, {op: "evaluate", function: script})?
  let observed = call(tab, {op: "evaluate", function: "() => location.href"})?.require(Str)?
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
  let control = shadowdriver.resolve("ONEFILE", "onefile", backend, values.get("session") ?? null, values.get("cdp-url") ?? null)?.endpoint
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
