##! Shared helpers for Letterboxd XSH tests.

use operations
use store

## A captured subprocess result.
export type Ran = {code: Int, out: Str, err: Str}

## The letterboxd package directory of a test file.
export proc home_of(ctx: TestContext) -> Result[Path, Error] { path.absolute(ctx.file)?.parent().parent() }
## The saved Letterboxd pages.
export proc fixtures_of(ctx: TestContext) -> Result[Path, Error] { (home_of(ctx)?) / "fixtures/pages" }

## The launcher that starts XSH scripts.
export proc xsh_path(ctx: TestContext) -> Result[Path, Error] { home_of(ctx)?.parent() / "xsh/run" }

## Run one XSH fixture script with the package module path.
export proc run_script(ctx: TestContext, script: Path, words: List[Str], extra: Map[Str] = {}) -> Result[Ran, Error] {
  let home = home_of(ctx)?
  let xsh = xsh_path(ctx)?
  var environment: Map[Bytes] = {}
  environment = environment.set("XSH_MODULE_PATH", bytes.from_text(home.display()))
  for {key, value} in extra { environment = environment.set(key, bytes.from_text(value)) }
  let argv = [xsh.display(), script.display(), @words]
  let got = process.capture(process.command_argv(xsh, argv, env: environment))?
  Ran(code: got.status.exit_code() ?? 255, out: got.stdout.decode_lossy(), err: got.stderr.decode_lossy())
}

## Run the fast fixture entrypoint with no pacing.
export proc run_fast(ctx: TestContext, words: List[Str], extra: Map[Str] = {}) -> Result[Ran, Error] {
  run_script(ctx, (home_of(ctx)?) / "fixtures/fast.xsh", words, extra)
}

## Run the tunable fixture entrypoint.
export proc run_knobs(ctx: TestContext, words: List[Str], extra: Map[Str] = {}) -> Result[Ran, Error] {
  run_script(ctx, (home_of(ctx)?) / "fixtures/knobs.xsh", words, extra)
}

## The fixture driver and fast timing environment for one test scenario.
export proc env_for(ctx: TestContext, scenario: Path, extra: Map[Str] = {}) -> Result[Map[Str], Error] {
  let home = home_of(ctx)?
  let xsh = xsh_path(ctx)?
  scenario.mkdir()?
  let wrapper = scenario / "driver"
  wrapper.write(f"#!/bin/sh\nexec '{xsh.display()}' '{home.display()}/fixtures/driver.xsh' \"$@\"\n")?
  wrapper.chmod(0o755)?
  var out: Map[Str] = {}
  out = out.set("LETTERBOXD_TEST_SCENARIO", scenario.display())
  out = out.set("LETTERBOXD_SHADOWDRIVER", wrapper.display())
  out = out.set("LETTERBOXD_CDP_URL", "http://127.0.0.1:1")
  out = out.set("LETTERBOXD_TEST_RECOVERY", "0,0")
  out = out.set("LETTERBOXD_TEST_SERVER_RETRIES", "1")
  out = out.set("LETTERBOXD_TEST_SERVER_BACKOFF", "1")
  out = out.set("LETTERBOXD_TEST_CHALLENGE_WAIT", "100")
  out = out.set("LETTERBOXD_TEST_CHALLENGE_POLL", "10")
  out = out.set("LETTERBOXD_TEST_BATCH", "500")
  out = out.set("LETTERBOXD_TEST_ROTATION", "15000")
  out = out.set("LETTERBOXD_TEST_FETCH_TIMEOUT", "1000")
  out = out.set("LETTERBOXD_TEST_NAVIGATION_TIMEOUT", "1000")
  for {key, value} in extra { out = out.set(key, value) }
  Ok(out)
}

## Run the knobs fixture entrypoint against a scenario directory.
export proc run_scenario(ctx: TestContext, scenario: Path, words: List[Str], extra: Map[Str] = {}) -> Result[Ran, Error] {
  run_knobs(ctx, words, env_for(ctx, scenario, extra)?)
}

## Run one shell signal script with the fixture environment and CLI words.
export proc run_signal(ctx: TestContext, scenario: Path, words: List[Str], script: Str, extra: Map[Str] = {}) -> Result[Ran, Error] {
  let home = home_of(ctx)?
  let xsh = xsh_path(ctx)?
  let environment = env_for(ctx, scenario, extra)?
  var bytes_env: Map[Bytes] = {}
  bytes_env = bytes_env.set("XSH_MODULE_PATH", bytes.from_text(home.display()))
  for {key, value} in environment { bytes_env = bytes_env.set(key, bytes.from_text(value)) }
  let argv = ["sh", "-c", script, "sh", xsh.display(), (home / "fixtures/knobs.xsh").display(), @words]
  let got = process.capture(process.command_argv("sh", argv, env: bytes_env))?
  Ran(code: got.status.exit_code() ?? 255, out: got.stdout.decode_lossy(), err: got.stderr.decode_lossy())
}

## Lowercase SHA-256 hex of a string.
export pure sha(url: Str) -> Str { bytes.from_text(url).sha256().hex() }

## Write one recorded result for a scenario key.
export proc write_result(dir: Path, folder: Str, key: Str, value: Any) -> Result[Unit, Error] {
  let target = dir / folder
  target.mkdir()?
  (target / f"{key}.json").write(json.encode(value)?)?
  Ok(())
}

## Append one fault result for a scenario key.
export proc add_result_fault(dir: Path, folder: Str, key: Str, value: Any) -> Result[Unit, Error] {
  let target = dir / folder
  target.mkdir()?
  let file = target / f"{key}.faults"
  let old = if file.exists()? { file.read_text()? } else { "" }
  file.write(old + json.encode(value)? + "\n")?
  Ok(())
}

proc recorded_dir() -> Path { (module.path() ?? p"support.xsh").parent() / "fixtures/recorded" }

## The recorded page.js film result for a fixture slug.
export proc recorded_film(slug: Str) -> Result[Any, Error] {
  json.read(recorded_dir() / f"film-{slug}.json")?
}

## Route all page.js film fetches for one slug to its recorded result.
export proc route_film(scenario: Path, fixtures: Path, slug: Str) -> Result[Unit, Error] {
  let _ = fixtures
  let film = recorded_film(slug)?
  let url = f"https://letterboxd.com/film/{slug}/"
  write_result(scenario, "films", sha(url), {kind: "ok", film: film})
}

## Route one film to an error result message.
export proc route_film_error(scenario: Path, slug: Str, message: Str) -> Result[Unit, Error] {
  route_film_failure(scenario, slug, "error", message)
}

## Route one film to any failure kind and message.
export proc route_film_failure(scenario: Path, slug: Str, kind: Str, message: Str) -> Result[Unit, Error] {
  let url = f"https://letterboxd.com/film/{slug}/"
  write_result(scenario, "films", sha(url), {kind: kind, error: message})
}

## Route one film to a synthetic distinct record copied from a recorded template.
export proc route_synthetic_film(scenario: Path, slug: Str, template: Str, id: Int) -> Result[Unit, Error] {
  let template_value = recorded_film(template)?
  let record = template_value.require(Map[Any])?
  let ids_value = json.get(record, ["ids"], null).require(Map[Any])?
  let ids = ids_value.set("letterboxd", id).set("slug", slug)
  let empty_reviews: List[Any] = []
  let film = record.set("ids", ids).set("title", f"Synthetic {id}").set("popularReviews", empty_reviews)
  let url = f"https://letterboxd.com/film/{slug}/"
  write_result(scenario, "films", sha(url), {kind: "ok", film: film})
}

## Queue one film fault result (challenge, session, server or error) before its base result.
export proc add_film_fault(scenario: Path, slug: Str, kind: Str, error: Str? = null, challenge_url: Str? = null) -> Result[Unit, Error] {
  let url = f"https://letterboxd.com/film/{slug}/"
  var spec: Map[Any] = {}
  spec = spec.set("kind", kind)
  if let message = error { spec = spec.set("error", message) }
  if let challenge = challenge_url { spec = spec.set("challengeUrl", challenge) }
  add_result_fault(scenario, "films", sha(url), spec)
}

## Queue a hanging film request before its base result.
export proc hang_film(scenario: Path, slug: Str) -> Result[Unit, Error] {
  let url = f"https://letterboxd.com/film/{slug}/"
  var spec: Map[Any] = {}
  spec = spec.set("hang", true)
  add_result_fault(scenario, "films", sha(url), spec)
}

## Queue one release index page error before its base result.
export proc fault_index_error(scenario: Path, year: Int, page: Int, message: Str) -> Result[Unit, Error] {
  let key = sha(index_base_url(year, page)?)
  var spec: Map[Any] = {}
  spec = spec.set("kind", "error")
  spec = spec.set("error", message)
  add_result_fault(scenario, "index", key, spec)
}

## The query-free base URL for one release index page.
export proc index_base_url(year: Int, page: Int) -> Result[Str, Error] {
  let url = operations.films_by_earliest_release_index_url(year, page, "x")?
  Ok(url.split("?", maxsplit: 1)[0])
}

## Route one release index page to a recorded index result or an empty page.
export proc route_index_page(dir: Path, fixtures: Path, year: Int, page: Int, file_name: Str?) -> Result[Unit, Error] {
  let _ = fixtures
  let key = sha(index_base_url(year, page)?)
  if let name = file_name {
    let recorded = json.read(recorded_dir() / f"{name}.json")?
    write_result(dir, "index", key, {kind: "ok", page: recorded})?
  } else {
    write_result(dir, "index", key, {kind: "ok", page: {entries: [], hasNext: false}})?
  }
  Ok(())
}

## Route one watched page by exact URL.
export proc route_watched_page(dir: Path, url: Str, entries: List[Any], has_next: Bool) -> Result[Unit, Error] {
  write_result(dir, "watched", sha(url), {kind: "ok", page: {entries: entries, hasNext: has_next}})?
  Ok(())
}

## Route one release index page with the given film slugs as its entries.
export proc route_custom_index(dir: Path, year: Int, page: Int, slugs: List[Str]) -> Result[Unit, Error] {
  var entries: List[Any] = []
  for index in range(slugs.len()) {
    entries += [{href: f"https://letterboxd.com/film/{slugs[index]}/", position: index + 1}]
  }
  let key = sha(index_base_url(year, page)?)
  write_result(dir, "index", key, {kind: "ok", page: {entries: entries, hasNext: false}})
}

## Route the release-year navigation that starts a scan (retained for callers).
export proc route_year(dir: Path, year: Int) -> Result[Unit, Error] {
  let _ = dir
  let _ = year
  Ok(())
}

## Set whether the replay challenge check reports clearance.
export proc route_challenge_state(dir: Path, clear: Bool) -> Result[Unit, Error] {
  (dir / "challenge.json").write(json.encode({clear: clear})?)?
  Ok(())
}

## Mark years through the current local year complete except the requested gaps.
export proc months_scans(path: Path, skip: List[Int]) -> Result[Unit, Error] {
  let archive = store.open(path)?
  let today = time.to_calendar_ms(time.now(), utc: false)?
  for year in range(1870, today.year + 1) {
    if year in skip { continue }
    store.record_scan(archive, year, 0, 0)?
  }
  store.close(archive)
}

## Film count in an archive root's database.
export proc archive_count(root: Path) -> Result[Int, Error] {
  let archive = store.open(root / "letterboxd.sqlite")?
  let count = store.film_count(archive)?
  store.close(archive)?
  count
}

## One stored review body by film id and viewing id.
export proc film_review_body(root: Path, film_id: Int, viewing_id: Str) -> Result[Str?, Error] {
  let archive = store.open(root / "letterboxd.sqlite")?
  let reviews = store.film_reviews(archive, film_id)?
  store.close(archive)?
  var found: Str? = null
  for review in reviews { if review.viewingId == viewing_id { found = review.bodyHtml } }
  found
}
