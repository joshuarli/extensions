##! Shared helpers for the Oedo researcher tests.

use fsutil

## The exit status and captured streams of one subprocess.
export type Ran = {code: Int, out: Str, err: Str}

## The repository's oedo-researcher package directory.
export proc home(ctx: TestContext) -> Result[Path, Error] {
  path.absolute(ctx.file)?.parent().parent()
}

## The repository root.
export proc repo(ctx: TestContext) -> Result[Path, Error] { home(ctx)?.parent() }

## The launcher that starts XSH scripts.
export proc xsh_binary(ctx: TestContext) -> Result[Path, Error] { repo(ctx)? / "xsh/run" }

## Read one recorded reference fixture.
export proc recorded(ctx: TestContext, name: Str) -> Result[Str, Error] {
  (home(ctx)? / "tests/fixtures/recorded" / name).read_text()?
}

## Run oedo-researcher/main.xsh with arguments.
export proc run_main(ctx: TestContext, words: List[Str]) -> Result[Ran, Error] {
  let base = home(ctx)?
  let xsh = xsh_binary(ctx)?
  let argv = [xsh.display(), (base / "main.xsh").display(), @words]
  let got = process.capture(process.command_argv(xsh, argv, env: {XSH_MODULE_PATH: base.display()}, timeout: 120s))?
  Ran(code: got.status.exit_code() ?? 255, out: got.stdout.decode_lossy(), err: got.stderr.decode_lossy())
}

## Run oedo-researcher/fixtures/fast.xsh with arguments.
export proc run_fast(ctx: TestContext, words: List[Str]) -> Result[Ran, Error] {
  let base = home(ctx)?
  let xsh = xsh_binary(ctx)?
  let argv = [xsh.display(), (base / "fixtures/fast.xsh").display(), @words]
  let got = process.capture(process.command_argv(xsh, argv, env: {XSH_MODULE_PATH: base.display()}, timeout: 120s))?
  Ran(code: got.status.exit_code() ?? 255, out: got.stdout.decode_lossy(), err: got.stderr.decode_lossy())
}

## Build a shadowdriver-tab wrapper that runs the replay fixture driver.
export proc driver_script(ctx: TestContext, dir: Path) -> Result[Path, Error] {
  let xsh = xsh_binary(ctx)?
  let path = dir / "driver"
  let script = "#!/bin/sh\nexec '" + xsh.display() + "' '" + (home(ctx)? / "fixtures/driver.xsh").display() + "' \"$@\"\n"
  fsutil.write_atomic_text(path, script)?
  path.chmod(0o755)?
  path
}
