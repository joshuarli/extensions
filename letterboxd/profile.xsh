##! The dedicated Letterboxd browser profile and its CDP endpoint.

use control

## Browsers to start, in order, when no endpoint answers.
export const CHROMIUM_EXECUTABLES = [
  "/Applications/Helium.app/Contents/MacOS/Helium",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
]

## The dedicated profile folder for a feature name.
export proc profile_dir(name: Str) -> Result[Path, Error] {
  let state_home = e"XDG_STATE_HOME" ?? ""
  let state_root = if state_home != "" { fp"{state_home}" } else { fp"{e"HOME" ?? ""}" / ".local" / "state" }
  Ok(state_root / "dl" / "browser-profiles" / name)
}

## The DevToolsActivePort port for a profile, or null.
export proc active_port(profile_dir_path: Path) -> Result[Int?, Error] {
  let file = profile_dir_path / "DevToolsActivePort"
  let text = match file.read_text() {
    Ok(found) => found
    Err(_) => { return null }
  }
  let first = text.split("\n", maxsplit: 1)[0]
  let port = first.trim().parse_int() ?? null
  if port != null and (port ?? 0) > 0 and (port ?? 0) < 65536 { port } else { null }
}

## Whether a CDP endpoint answers its version probe.
export proc answers(cdp_url: Str) -> Result[Bool, Error] {
  match net.request({method: "GET", url: cdp_url + "/json/version", timeout: 2s, fail_status: false}) {
    Ok(response) => response.status >= 200 and response.status < 300
    Err(_) => false
  }
}

## A live endpoint recorded in a profile, or null.
export proc live_endpoint(profile_dir_path: Path) -> Result[Str?, Error] {
  let port = active_port(profile_dir_path)?
  guard port != null else { return null }
  let cdp_url = f"http://127.0.0.1:{port ?? 0}"
  if answers(cdp_url)? { cdp_url } else { null }
}

## The first existing executable among candidate paths.
export proc first_executable(candidates: List[Str]) -> Result[Str?, Error] {
  for candidate in candidates {
    let path = fp"{candidate}"
    match fs.access(path, execute: true) {
      Ok(true) => return candidate
      Ok(false) => ()
      Err(_) => ()
    }
  }
  null
}

## Arguments for a dedicated-profile browser launch.
export pure launch_argv(executable: Str, profile_dir_path: Path) -> List[Str] {
  [
    executable,
    f"--user-data-dir={profile_dir_path.display()}",
    "--remote-debugging-port=0",
    "--no-first-run",
    "--no-default-browser-check",
    "--use-mock-keychain",
    "about:blank",
  ]
}

## Return the CDP endpoint of the browser that owns the profile, launching one when needed.
export proc ensure(
  run_: control.Run?,
  profile_dir_path: Path,
  pace: Int = 100,
  executables: List[Str] = CHROMIUM_EXECUTABLES,
  launch_timeout_ms: Int = 30000,
  poll_ms: Int = 100,
) -> Result[Str, Error] {
  profile_dir_path.mkdir()?
  let running = live_endpoint(profile_dir_path)?
  if running != null { return running ?? "" }
  let executable = first_executable(executables)?
  if executable == null {
    fail f"No Chromium browser found. Install one of {executables.join(", ")} or pass a CDP endpoint."
  }
  let chosen = executable ?? ""
  let active = profile_dir_path / "DevToolsActivePort"
  let _ = active.remove()
  eprint f"Launching {chosen} with profile {profile_dir_path.display()}"
  let argv = launch_argv(chosen, profile_dir_path)
  match process.spawn(process.command_argv(chosen, argv, detach: true)) {
    Ok(_) => ()
    Err(error) => { fail f"Could not launch {chosen}: {error.message}" }
  }
  let deadline = time.now() + launch_timeout_ms
  while time.now() < deadline {
    if let active_run = run_ {
      control.pause(active_run, poll_ms * pace / 100)?
    } else {
      time.sleep(time.millis(poll_ms))
    }
    let endpoint = live_endpoint(profile_dir_path)?
    if endpoint != null { return endpoint ?? "" }
  }
  fail f"The browser for profile {profile_dir_path.display()} did not open a debugging port. If that profile is already open without remote debugging, quit it and retry."
}
