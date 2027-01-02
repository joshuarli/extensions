##! Shared helpers for resolve XSH tests.

## A captured subprocess result.
export type Ran = {code: Int, out: Str, err: Str}

## The resolve package directory of a test file.
export proc home_of(ctx: TestContext) -> Result[Path, Error] { path.absolute(ctx.file)?.parent().parent() }

## The launcher that starts XSH scripts.
export proc xsh_path(ctx: TestContext) -> Result[Path, Error] { home_of(ctx)?.parent() / "xsh/run" }

## Run one XSH fixture script with the package module path.
export proc run_script(ctx: TestContext, script: Path, words: List[Str], extra: Map[Str] = {}) -> Result[Ran, Error> {
  let home = home_of(ctx)?
  let xsh = xsh_path(ctx)?
  var environment: Map[Bytes] = {}
  environment = environment.set("XSH_MODULE_PATH", bytes.from_text(home.display()))
  for {key, value} in extra { environment = environment.set(key, bytes.from_text(value)) }
  let argv = [xsh.display(), script.display(), @words]
  let got = process.capture(process.command_argv(xsh, argv, env: environment, timeout: 60s))?
  Ran(code: got.status.exit_code() ?? 255, out: got.stdout.decode_lossy(), err: got.stderr.decode_lossy())
}

## The fixture driver and fast timing environment for one test scenario.
export proc env_for(ctx: TestContext, scenario: Path, extra: Map[Str] = {}) -> Result[Map[Str], Error> {
  let home = home_of(ctx)?
  let xsh = xsh_path(ctx)?
  scenario.mkdir()?
  let wrapper = scenario / "driver"
  wrapper.write(f"#!/bin/sh\nexec '{xsh.display()}' '{home.display()}/fixtures/driver.xsh' \"$@\"\n")?
  wrapper.chmod(0o755)?
  var out: Map[Str] = {}
  out = out.set("RESOLVE_TEST_SCENARIO", scenario.display())
  out = out.set("RESOLVE_SHADOWDRIVER", wrapper.display())
  out = out.set("RESOLVE_CDP_URL", "http://127.0.0.1:1")
  out = out.set("RESOLVE_TEST_CHALLENGE_WAIT", "200")
  out = out.set("RESOLVE_TEST_CHALLENGE_POLL", "10")
  out = out.set("RESOLVE_TEST_SUBMIT_TIMEOUT", "2000")
  out = out.set("RESOLVE_TEST_NAVIGATION_TIMEOUT", "2000")
  out = out.set("RESOLVE_TEST_PACE", "0")
  for {key, value} in extra { out = out.set(key, value) }
  Ok(out)
}

## Run the knobs fixture entrypoint against a scenario directory.
export proc run_scenario(ctx: TestContext, scenario: Path, words: List[Str], extra: Map[Str] = {}) -> Result[Ran, Error> {
  run_script(ctx, (home_of(ctx)?) / "fixtures/knobs.xsh", words, env_for(ctx, scenario, extra)?)
}

## The scenario's recorded requests, or an empty list.
export proc request_lines(scenario: Path) -> Result[List[Str], Error> {
  let file = scenario / "requests"
  if !file.exists()? { return Ok([]) }
  Ok(file.read_lines()?)
}

## Write the fixture driver's scenario state files.
export proc route_state(scenario: Path, state: Str, result: Str? = null, message: Str? = null) -> Result[Unit, Error> {
  scenario.mkdir()?
  (scenario / "state").write(state)?
  if let value = result { (scenario / "result").write(value)? }
  if let value = message { (scenario / "message").write(value)? }
  Ok(())
}

## Run one shell script that waits for the run to reach a point, acts on
## the scenario, and reports the run's exit status and output.
export proc run_with_human(ctx: TestContext, scenario: Path, words: List[Str], script: Str, extra: Map[Str> = {}) -> Result[Ran, Error> {
  let home = home_of(ctx)?
  let xsh = xsh_path(ctx)?
  let environment = env_for(ctx, scenario, extra)?
  var bytes_env: Map[Bytes] = {}
  bytes_env = bytes_env.set("XSH_MODULE_PATH", bytes.from_text(home.display()))
  for {key, value} in environment { bytes_env = bytes_env.set(key, bytes.from_text(value)) }
  let argv = ["sh", "-c", script, "sh", xsh.display(), (home / "fixtures/knobs.xsh").display(), @words]
  let got = process.capture(process.command_argv("sh", argv, env: bytes_env, timeout: 60s))?
  Ran(code: got.status.exit_code() ?? 255, out: got.stdout.decode_lossy(), err: got.stderr.decode_lossy())
}
