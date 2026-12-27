##! Shared helpers for the Instagram archiver's native tests.

use fsutil

## The exit status and captured streams of one subprocess.
export type Ran = {code: Int, out: Str, err: Str}

## The repository's instagram package directory.
export proc home(ctx: TestContext) -> Result[Path, Error] {
  path.absolute(ctx.file)?.parent().parent()
}

## The repository root.
export proc repo(ctx: TestContext) -> Result[Path, Error] { home(ctx)?.parent() }

## The XSH binary of the pinned runtime.
export proc xsh_binary(ctx: TestContext) -> Result[Path, Error] {
  let named = e"INSTAGRAM_XSH" ?? ""
  if named != "" { return fp"{named}" }
  match process.which("xsh") {
    Ok(found) => { return found }
    Err(_) => ()
  }
  let host_result = process.capture(process.command_argv("uname", ["uname", "-sm"]))?
  let host = host_result.stdout.decode_lossy().trim()
  let target = match host {
    "Darwin arm64" => "aarch64-apple-darwin"
    "Linux x86_64" => "x86_64-unknown-linux-musl"
    "Linux aarch64" => "aarch64-unknown-linux-musl"
    "Linux arm64" => "aarch64-unknown-linux-musl"
    else => { fail f"no XSH runtime target for {host}" }
  }
  let lock = fsutil.read_text_or_null(home(ctx)? / "xsh-runtime.lock")? ?? ""
  for line in lock.split("\n") {
    if line.starts_with(target + " ") {
      let fields = line.split(" ")
      if fields.len() >= 4 {
        let candidate = fp"{e"HOME" ?? ""}/.cache/usr-xsh/{fields[3]}"
        if candidate.exists()? { return candidate }
      }
    }
  }
  fail "Put xsh on PATH or set INSTAGRAM_XSH to an xsh binary."
}

## Run instagram/main.xsh with arguments.
export proc run_main(ctx: TestContext, words: List[Str]) -> Result[Ran, Error] {
  let base = home(ctx)?
  let xsh = xsh_binary(ctx)?
  let argv = [xsh.display(), (base / "main.xsh").display(), "--", @words]
  let got = process.capture(process.command_argv(xsh, argv, env: {XSH_MODULE_PATH: base.display()}, timeout: 30s))?
  Ran(code: got.status.exit_code() ?? 255, out: got.stdout.decode_lossy(), err: got.stderr.decode_lossy())
}

## Run fixtures/fast.xsh with arguments.
export proc run_fast(ctx: TestContext, words: List[Str]) -> Result[Ran, Error] {
  let base = home(ctx)?
  let xsh = xsh_binary(ctx)?
  let argv = [xsh.display(), (base / "fixtures/fast.xsh").display(), "--", @words]
  let got = process.capture(process.command_argv(xsh, argv, env: {XSH_MODULE_PATH: base.display()}, timeout: 60s))?
  Ran(code: got.status.exit_code() ?? 255, out: got.stdout.decode_lossy(), err: got.stderr.decode_lossy())
}

## Run the TypeScript CLI with arguments.
export proc run_ts(ctx: TestContext, words: List[Str]) -> Result[Ran, Error] {
  let root = repo(ctx)?
  let cli = root / "instagram-archive-cli/src/cli.ts"
  let got = process.capture(process.command_argv("node", ["node", cli.display(), @words], cwd: root, timeout: 30s))?
  Ran(code: got.status.exit_code() ?? 255, out: got.stdout.decode_lossy(), err: got.stderr.decode_lossy())
}

## Write a legacy collection state and records file.
export proc seed_collection(root: Path, kind: Str, key: Str, state_lines: List[Str], record_lines: List[Str]) -> Result[Path, Error] {
  let dir = root / ("@" + key)
  dir.mkdir()?
  fsutil.write_atomic_text(dir / "state.json", state_lines.join(""))?
  fsutil.write_atomic_text(dir / "records.jsonl", record_lines.join(""))?
  dir
}

## Build a shadowdriver-tab wrapper that runs the replay fixture driver.
export proc driver_script(ctx: TestContext, dir: Path) -> Result[Path, Error] {
  let xsh = xsh_binary(ctx)?
  let path = dir / "driver"
  fsutil.write_atomic_text(path, f"#!/bin/sh\nexec '{xsh.display()}' '{(home(ctx)? / "fixtures/driver.xsh").display()}' \"$@\"\n")?
  path.chmod(0o755)?
  path
}

## Append a request line and return all request lines so far.
export proc request_log(scenario: Path) -> Result[List[Str], Error] {
  let log = scenario / "requests"
  if !(log.exists()?) { return [] }
  log.read_lines()?
}

## Clear the request log for a second phase of a test.
export proc clear_requests(scenario: Path) -> Result[Unit, Error] {
  fsutil.remove_if_exists(scenario / "requests")
}
