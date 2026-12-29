##! Resolve the browser backend, CDP endpoint and Shadowdriver executable.

## A resolved browser backend.
export type Resolved = {kind: Str, session: Str?, endpoint: Str}

type Ran = {ok: Bool, out: Str, detail: Str}

pure clipped(text: Str) -> Str {
  let line = text.trim()
  if line.count_chars() > 400 { line[..400] } else { line }
}

proc bctl(words: List[Str], limit: Duration) -> Result[Ran, Error] {
  let name = e"X_ARCHIVE_BCTL" ?? "bctl"
  match process.capture(process.command_argv(name, [name, @words], timeout: limit)) {
    Ok(found) => {
      let out = found.stdout.decode_lossy()
      let detail = found.stderr.decode_lossy()
      Ran(ok: found.status.ok, out: out.trim(), detail: clipped(if detail == "" { out } else { detail }))
    }
    Err(e) => Ran(ok: false, out: "", detail: clipped(e.message))
  }
}

## Resolve backend options to a CDP endpoint, launching a bctl session when named.
export proc resolve(backend: Str?, session: Str?, cdp_url: Str?) -> Result[Resolved, Error] {
  let named = backend ?? e"X_ARCHIVE_BACKEND" ?? "helium"
  if named not in ["helium", "bctl"] { fail f"Unknown backend \"{named}\" (expected \"helium\" or \"bctl\")." }
  let session_name = session ?? e"X_ARCHIVE_SESSION" ?? "xarchive"
  let explicit = cdp_url ?? e"X_ARCHIVE_CDP_URL" ?? ""
  if explicit != "" {
    return Resolved(kind: named, session: if named == "bctl" { session_name } else { null }, endpoint: explicit)
  }
  if named == "helium" { return Resolved(kind: named, session: null, endpoint: "http://127.0.0.1:9222") }
  let up = bctl(["up", session_name, "--profile", session_name], 180s)?
  if !up.ok { fail f"The bctl session \"{session_name}\" is not available ({if up.detail == "" { "bctl failed" } else { up.detail }}). Run bctl doctor. Sign in once with: bctl profile login {session_name}" }
  let minted = bctl(["cdp-url", session_name], 30s)?
  if !minted.ok or minted.out == "" { fail f"bctl could not mint a CDP URL for session \"{session_name}\": {minted.detail}" }
  Resolved(kind: named, session: session_name, endpoint: minted.out)
}

## The Shadowdriver tab executable.
export proc driver() -> Result[Path, Error] {
  let named = e"X_ARCHIVE_SHADOWDRIVER" ?? ""
  if named != "" { return fp"{named}" }
  guard let found = process.which("shadowdriver-tab") else { fail "shadowdriver-tab is not on PATH. Install it from the shadowdriver repository with: cargo install --path . --bin shadowdriver-tab" }
  found
}

## The downloads root for X archives.
export proc downloads_root(out: Str?) -> Result[Path, Error] {
  if let value = out {
    if value != "" { return fp"{value}" }
  }
  let configured = e"X_ARCHIVE_DOWNLOADS" ?? ""
  if configured != "" { return fp"{configured}" }
  let dl = e"DL_ROOT" ?? ""
  if dl != "" { return fp"{dl}/x" }
  let home = e"HOME" ?? ""
  fp"{home}/.local/share/dl/x"
}

proc state_root() -> Result[Path, Error] {
  let configured = e"X_ARCHIVE_STATE" ?? ""
  if configured != "" { return fp"{configured}/x-archive" }
  let xdg = e"XDG_STATE_HOME" ?? ""
  if xdg != "" { return fp"{xdg}/x-archive" }
  let home = e"HOME" ?? ""
  fp"{home}/.local/state/x-archive"
}

## The local collection database path for one account and kind.
export proc store_path(user_id: Str, kind: Str) -> Result[Path, Error] {
  let root = state_root()?
  root / "stores" / user_id / f"{kind}.db"
}
