##! Load the suite in a running Chromium, or print the manual installation steps.

use interruption

let signals = interruption.open()?
defer interruption.finish(signals)
on SIGINT [fs, process, error] { interruption.stop(signals, "INT") }
on SIGTERM [fs, process, error] { interruption.stop(signals, "TERM") }

type Loaded = {id: Str, reloaded: Bool}

proc probe(endpoint: Str) -> Result[Str, Error] {
  let base = rx"/+$".replace(endpoint, with: "")
  let response = net.request({method: "GET", url: base + "/json/version", timeout: 2s, redirects: 0, fail_status: true})?
  let version = json.decode(response.body.utf8()?)?
  json.get(version, ["Browser"], null).require(Str) ?? "Chromium"
}

proc load(endpoint: Str, path: Path) -> Result[Loaded, Error] {
  let driver = process.script_path()?.resolve()?.parent() / "install-extension.mjs"
  let call = process.command_argv("node", ["node", driver.display(), path.display()], env: {DL_CDP_URL: endpoint}, timeout: 30s)
  let reply = process.capture(call)?
  guard reply.status.ok else { fail reply.stderr.decode_lossy().trim() }
  let result = json.decode(reply.stdout.utf8()?)?.require(Loaded)?
  guard result.id != "" else { fail "CDP loaded the suite extension but returned no extension id." }
  result
}

proc manual(path: Path) {
  print f"To load it manually: open chrome://extensions in Helium or Chrome, enable Developer mode, click Load unpacked, and select:\n  {path}"
}

let endpoint = e"DL_CDP_URL" ?? "http://127.0.0.1:9222"
let suite = path.absolute(p"dist/extension-suite")?
let version = probe(endpoint)
if version is Err(_) {
  print f"No browser answering on {endpoint}."
  manual(suite)
  exit 0
}
match load(endpoint, suite) {
  Ok(result) => {
    let action = if result.reloaded { "Reloaded" } else { "Loaded" }
    print f"{action} dl ({result.id}) from {suite} in {version?} ({endpoint})."
  }
  Err(e) => {
    eprint f"Could not load the suite over CDP at {endpoint}: {e.message}"
    manual(suite)
    exit 1
  }
}
