##! Find a browser and drive one of its tabs through the shadowdriver-tab executable.

## Driver: the process stopped or went quiet. Refused: a command failed. Silent: a command ran out of time in the page.
export error Failure = Driver(message: Str) | Refused(message: Str) | Silent(message: Str)
## The browser a command attaches to. Session names the bctl session, and is null for Helium.
export type Resolved = {session: Str?, endpoint: Str}
## A message sent to the driver whose answer has not been read.
export type Pending = {handle: ProcessHandle, deadline: Int, starting: Bool}
## An answer from the driver.
export type Reply = {value: Any}

type Ran = {ok: Bool, out: Str, detail: Str}

const LINE = 40 * 1024 * 1024
const START_MS = 30000
const GRACE_MS = 10000

pure clipped(text: Str) -> Str {
  let line = text.trim()
  if line.count_chars() > 400 { line[..400] } else { line }
}

proc setting(prefix: Str, name: Str) -> Str? {
  let found = env.get(f"{prefix}_{name}") ?? ""
  if found == "" { null } else { found }
}

proc bctl(prefix: Str, words: List[Str], limit: Duration) -> Result[Ran, Error] {
  let name = setting(prefix, "BCTL") ?? "bctl"
  match process.capture(process.command_argv(name, [name, @words], timeout: limit)) {
    Ok(found) => {
      let out = found.stdout.decode_lossy()
      let detail = found.stderr.decode_lossy()
      Ran(ok: found.status.ok, out: out.trim(), detail: clipped(if detail == "" { out } else { detail }))
    }
    Err(e) => Ran(ok: false, out: "", detail: clipped(e.message))
  }
}

## Find the CDP endpoint, starting the bctl session when that backend is chosen.
## Options win over the PREFIX_BACKEND, PREFIX_SESSION and PREFIX_CDP_URL variables.
export proc resolve(prefix: Str, default_session: Str, backend: Str?, session: Str?, cdp_url: Str?) -> Result[Resolved, Error] {
  let kind = backend ?? setting(prefix, "BACKEND") ?? "helium"
  fail f"Unknown backend \"{kind}\" (expected \"helium\" or \"bctl\")." if kind not in ["helium", "bctl"]
  let name = session ?? setting(prefix, "SESSION") ?? default_session
  let used = if kind == "bctl" { name } else { null }
  let given = cdp_url ?? setting(prefix, "CDP_URL") ?? ""
  return Resolved(session: used, endpoint: given) if given != ""
  return Resolved(session: used, endpoint: "http://127.0.0.1:9222") if kind == "helium"
  let up = bctl(prefix, ["up", name, "--profile", name], 180s)?
  fail f"The bctl session \"{name}\" is not available ({if up.detail == "" { "bctl failed" } else { up.detail }}). Run bctl doctor. Sign in once with: bctl profile login {name}" if !up.ok
  let minted = bctl(prefix, ["cdp-url", name], 30s)?
  fail f"bctl could not mint a CDP URL for session \"{name}\": {minted.detail}" if !minted.ok or minted.out == ""
  Resolved(session: used, endpoint: minted.out)
}

## The shadowdriver-tab executable: PREFIX_SHADOWDRIVER, else the one on PATH.
export proc executable(prefix: Str) -> Result[Path, Error] {
  if let named = setting(prefix, "SHADOWDRIVER") { return fp"{named}" }
  guard let found = process.which("shadowdriver-tab") else {
    fail "shadowdriver-tab is not on PATH. Install it from the shadowdriver repository with: cargo install --path . --bin shadowdriver-tab"
  }
  found
}

proc write_line(handle: ProcessHandle, text: Str) -> Result[Unit, Error] {
  let line = bytes.from_text(text + "\n")
  var sent = 0
  while sent < line.len() {
    match handle.write_stdin(line.slice(sent), timeout: 5s) {
      Ok(0) => return Err(Failure.Driver("The browser driver stopped."))
      Ok(count) => sent += count
      Err(e) => return Err(Failure.Driver(f"The browser driver stopped: {e.message}"))
    }
  }
  Ok(())
}

## Start a driver with a tab for the first origin, hidden unless visible is set. Requests to the others are only observed.
## The tab is open once poll answers; cancel the handle if that fails.
export proc start(driver: Path, endpoint: Str, origins: List[Str], visible: Bool = false) -> Result[Pending, Error] {
  fail "Invalid browser endpoint." if rx"[\r\n]".matches(endpoint)
  let first = origins[0]
  let others = origins[1..]
  let flags = if visible { ["--visible"] } else { [] }
  let handle = process.spawn_duplex(process.command_argv(driver, [driver.display(), "-", first, @flags, @others]), 48h)?
  if let Err(e) = write_line(handle, endpoint) {
    handle.cancel()
    return Err(e)
  }
  Pending(handle:, deadline: time.now() + START_MS, starting: true)
}

## Send one command. Read its answer with poll before sending the next.
export proc send(handle: ProcessHandle, command: Map[Any], limit_ms: Int) -> Result[Pending, Error] {
  var sending = command
  sending["timeout_ms"] = limit_ms
  write_line(handle, json.encode(sending)?)?
  Pending(handle:, deadline: time.now() + limit_ms + GRACE_MS, starting: false)
}

proc closed(pending: Pending) -> Result[Error, Error] {
  return Failure.Driver("The browser driver closed.") if !pending.starting
  let detail = (pending.handle.read_stderr(2000) ?? null) ?? b""
  let text = detail.decode_lossy().trim()
  Failure.Driver(f"Could not open a browser tab: {if text == "" { "no message" } else { text }}")
}

## Wait a quarter second for the answer. Null means not yet, so callers can check for a stop signal between calls.
export proc poll(pending: Pending) -> Result[Reply?, Error] {
  match pending.handle.read_stdout_line(LINE, timeout: 250ms) {
    Ok(found) => {
      return Err(closed(pending)?) if found == null
      return Reply(value: null) if pending.starting
      let reply = json.decode(found as Str)?
      return Reply(value: json.get(reply, ["value"], null)) if json.get(reply, ["ok"], false) == true
      let detail = f"The browser failed: {json.get(reply, ["error"], null).require(Str) ?? "unknown"}"
      Err(if json.get(reply, ["timed_out"], false) == true { Failure.Silent(detail) } else { Failure.Refused(detail) })
    }
    Err(ProcessError.Timeout {..}) => {
      return null if time.now() <= pending.deadline
      Err(Failure.Driver(if pending.starting { "The browser driver did not start." } else { "The browser did not answer." }))
    }
    Err(e) => Err(Failure.Driver(f"The browser driver failed: {e.message}"))
  }
}

## Wait for the answer without checking for anything else.
export proc answer(pending: Pending) -> Result[Any, Error] {
  while true {
    if let reply = poll(pending)? { return reply.value }
  }
}

## Close the tab. The driver closes it when its input ends, and is stopped if it does not.
export proc close(handle: ProcessHandle) -> Result[Unit, Error] {
  let _ = handle.close_stdin()
  while true {
    if let Ok(found) = handle.read_stdout(65536, timeout: 5s) {
      break when found == null
    } else {
      break
    }
  }
  handle.cancel()
  Ok(())
}
