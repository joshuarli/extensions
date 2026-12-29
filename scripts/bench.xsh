##! Select, validate and run the extension workloads.

use attribution
use budget

use interruption

let signals = interruption.open()?
defer interruption.finish(signals)
on SIGINT [fs, process, error] { interruption.stop(signals, "INT") }
on SIGTERM [fs, process, error] { interruption.stop(signals, "TERM") }

type Comparator = {name: Str, version: Str, path: Str}
enum Area: Str { Onefile = "onefile", Assembly = "onefile-cli", Extension = "extension", Export = "x-archive" }
enum Tier: Str { Change = "change", Scenario = "scenario" }
type Workload = {name: Str, area: Area, tier: Tier, purpose: Str, fixture: Str?}

pure registry() -> List[Workload] {
  let fixtures = ["text-unicode.html", "article.html", "resources.html", "styles.html"]
  let names = ["small", "article", "image-heavy", "css-heavy"]
  let pages = [Workload(name: names[i], area: Onefile, tier: Change, purpose: f"browser save of {names[i]} page", fixture: fixtures[i]) for i in range(names.len())]
  pages + [
    Workload(name: "onefile-assemble", area: Assembly, tier: Change, purpose: "CLI archive assembly from a real article fixture", fixture: null),
    Workload(name: "x-export", area: Export, tier: Change, purpose: "X conversation parse and 500-record export re-read", fixture: null),
    Workload(name: "extension-startup", area: Extension, tier: Change, purpose: "installed service-worker startup in a fresh Chromium profile", fixture: null),
    Workload(name: "upstream-compare", area: Onefile, tier: Scenario, purpose: "interleaved comparison against the pinned upstream build", fixture: null),
  ]
}

pure options(argv: List[Str], key: Str) -> List[Str] {
  let prefix = f"--{key}="
  [arg[prefix.count_chars()..] for arg in argv if arg.starts_with(prefix)]
}

pure select(all: List[Workload], tier: Str, names: List[Str], areas: List[Str], skips: List[Str]) -> Result[List[Workload], Error] {
  if tier == "full" { fail "Full is manual only; choose --tier=edit|change|scenario." }
  if tier not in ["change", "scenario"] { fail "Unknown tier." }
  let known = [w.name for w in all]
  for name in names { if name not in known { fail "Unknown workload." } }
  let filters = areas.require(List[Area])
  if filters is Err(_) { fail "Unknown area." }
  for name in skips { if name not in known { fail "Unknown skip name." } }
  let selected = [w for w in all if (tier == "scenario" or w.tier == Change) and (names.is_empty() or w.name in names) and (areas.is_empty() or w.area in filters?) and w.name not in skips]
  if selected.is_empty() { fail "Selection matches no workload." }
  selected
}

proc edit() -> Result[Unit, Error] {
  let script = process.script_path()?.resolve()?
  for flags in ["--list", "--tier=full", "--workload=missing", "--area=missing", "--skip=small", "--workload=small --skip=small", "--dry-run", "--bogus"] {
    let expected = if flags in ["--list", "--skip=small", "--dry-run"] { 0 } else { 2 }
    let result = process.capture(process.command_argv("xsh/run", ["xsh/run", script.display(), "--dry-run", @flags.split(" ")]))?
    if !result.status.exited_with(expected) { fail f"Edit check failed for {flags}" }
  }
  let before = [{cpuSeconds: n, work: 5} for n in [10, 11, 10, 12, 10]]
  let after = [{cpuSeconds: n, work: 5} for n in [10.5, 11.0, 10.0, 12.5, 10.5]]
  guard budget.compare(before, after)["verdict"] == "within" else { fail "Budget check failed" }
  print "Selection, dry-run, exclusion and paired-budget checks passed; Full excluded."
  Ok(())
}

proc host_state() -> Str {
  let result = process.capture(process.command_argv("perf-gate-ready", ["perf-gate-ready", "-1"]))
  if let Ok(check) = result {
    return "quiet" if check.status.ok
    return "busy" if check.status.exited_with(75)
  }
  "unreadable"
}

proc free_space() -> Result[Float, Error] {
  let data = run.text df -k .
  let fields = rx"\S+".find(data.lines()[1])
  (fields[3].text.parse_float()? / 1048576.0 * 10.0).round()?.float() / 10.0
}

proc preflight(selected: List[Workload], comparator: Comparator) -> Result[Str, Error] {
  let areas = [w.area for w in selected]
  var problems: List[Str] = []
  var warnings: List[Str] = []
  if Onefile in areas or Assembly in areas {
    for kind in ["capture", "loader"] {
      let bundle = fp"dist/extension-suite/inject/onefile/{kind}.js"
      let source = if kind == "capture" { p"onefile-core/src/inject/capture.ts" } else { p"extension-onefile/src/inject/loader.ts" }
      if !bundle.exists()? { problems += [f"{bundle} missing: run pnpm run dist"] } else if fs.stat(source)?.mtime_ns > fs.stat(bundle)?.mtime_ns { warnings += [f"{bundle} is older than {source}; rebuild if unintended"] }
    }
  }
  for w in selected {
    if let fixture = w.fixture {
      let path = fp"extension-onefile/test/fixtures/{fixture}"
      if !path.exists()? { problems += [f"{path} missing: fixture not pinned in this checkout"] }
    }
  }
  if Export in areas and !p"x-archive-core/test/fixtures/conversation-page.html".exists()? {
    problems += ["x-archive-core/test/fixtures/conversation-page.html missing: fixture not pinned in this checkout"]
  }
  if Extension in areas and !p"dist/extension-suite/manifest.json".exists()? {
    problems += ["dist/extension-suite/manifest.json missing: run pnpm run dist"]
  }
  if Extension in areas or Onefile in areas {
    let browser = run.capture --text node -e "import('playwright').then(m=>process.stdout.write(m.chromium.executablePath()))"
    if !browser.status.ok or browser.stdout == "" or !fp"{browser.stdout}".exists()? {
      problems += ["Chromium missing: install the Playwright browser before browser workloads"]
    }
  }
  if Scenario in [w.tier for w in selected] {
    let dir = fp"{comparator.path}"
    if !dir.exists()? {
      problems += [f"{comparator.name}@{comparator.version} missing at {dir}: provision the pinned comparator"]
    } else {
      let version = try { json.get(json.read(dir / "package.json")?, ["version"])?.require(Str)? }
      let actual = version ?? "unknown"
      if actual != comparator.version { problems += [f"{dir} is {actual}, expected {comparator.version}"] }
    }
  }
  let free = free_space() ?? null
  if free != null and free < 2.0 { problems += [f"less than 2 GiB free disk ({free} GiB)"] }
  if !problems.is_empty() {
    for issue in problems { eprint f"Problem: {issue}" }
    fail "Nothing ran. Fix the problems above and rerun."
  }
  for warning in warnings { print f"Warning: {warning}" }
  let host = host_state()
  let disk = if free == null { "unknown" } else { f"{free}" }
  let validity = if host == "quiet" { "quiet host" } else { "busy host: ratios only" }
  print f"Host: {host}; free disk: {disk} GiB. Timing validity: {validity}."
  let labels = [f"{w.area}/{w.name}" for w in selected]
  print f"Selected: {labels.join(", ")}."
  host
}

proc browser(w: Workload, output: Path) -> Result[attribution.Outcome, Error] {
  let command = ["pnpm", "exec", "playwright", "test", "--config", "extension-onefile/playwright.perf.config.ts", "--workers=1"]
  let plan = if w.tier == Scenario { process.command_argv("pnpm", command) } else {
    process.command_argv("pnpm", command + ["-g", f"perf {w.name}:"], env: {BENCH_ONEFILE_ONLY: "1"})
  }
  let started = time.now()
  let result = process.capture(plan)?
  (output / f"{w.name}.log").write_atomic(bytes.concat([result.stdout, result.stderr]))?
  var samples: List[Any] = []
  let names = if w.tier == Scenario { [page.name for page in registry() if page.fixture != null] } else { [w.name] }
  for name in names {
    let source = fp".work/tmp/perf-results/{name}.json"
    if source.exists()? and fs.stat(source)?.mtime_ns / 1000000 >= started {
      samples += json.read(source)?.require(List[Any])?
    }
  }
  let code = if samples.is_empty() { 1 } else { result.status.exit_code() ?? 1 }
  (output / f"{w.name}.json").write_atomic(json.encode(samples)? + "\n")?
  attribution.Outcome(status: code, count: samples.len(), cost: null)
}

pure driver(name: Str, file: Str) -> List[Str] {
  if name == "onefile-assemble" { ["xsh/run", "onefile/bench.xsh", file] } else if name == "x-export" { ["xsh/run", "scripts/workloads/x-export.xsh", file] } else { ["node", "scripts/workloads/extension-startup.mjs", file] }
}

proc execute(selected: List[Workload], skips: List[Str], tier: Str, host: Str, pin: Comparator) -> Result[Int, Error] {
  let now = time.now()
  let output = fp".work/tmp/bench-{now}"
  output.mkdir(parents: true)?
  var workloads: List[Map[Any]] = []
  var failed = false
  for w in selected {
    let started = time.now()
    let file = output / f"{w.name}.json"
    let result = if w.area == Onefile { browser(w, output)? } else {
      attribution.run_workload(w.name, output, driver(w.name, file.display()))?
    }
    if result.status != 0 { failed = true }
    let elapsed = time.now() - started
    let status = if result.status == 0 { "completed" } else { "failed" }
    workloads += [{name: w.name, area: w.area, tier: w.tier, status, durationMs: elapsed, samples: result.count, cpuSecondsPerSample: result.cost, output: file.display()}]
    print f"{w.area}/{w.name}: status={result.status} samples={result.count} duration_ms={elapsed}"
  }
  let fraction = f"{1000 + now % 1000}"[1..]
  let generatedAt = time.format_ms(now, "%Y-%m-%dT%H:%M:%S", utc: true)? + f".{fraction}Z"
  let timingValidity = if host == "quiet" { "quiet host" } else { "busy host: ratios only" }
  let comparator = if Scenario in [w.tier for w in selected] { pin } else { null }
  let exclusions = ["Full (manual only)"] + [f"skip {name}" for name in skips]
  let summary = {generatedAt, tier, host, timingValidity, comparator, workloads, exclusions}
  (output / "summary.json").write_atomic(json.encode(summary)? + "\n")?
  print f"Summary: {output}/summary.json; completion is not a performance verdict."
  if failed { 1 } else { 0 }
}

proc start(argv: List[Str]) -> Result[Int, Error] {
  for arg in argv {
    if arg not in ["--list", "--check", "--dry-run"] and !rx"^--(budget|tier|workload|area|skip)=.+".matches(arg) {
      eprint "Unknown argument."
      return 2
    }
  }
  let budgets = options(argv, "budget")
  if !budgets.is_empty() {
    let pair = budgets[0].split(",")
    if pair.len() != 2 or "" in pair or !fp"{pair[0]}".exists()? or !fp"{pair[1]}".exists()? {
      eprint "--budget needs two existing result JSON paths: BASE,CAND"
      return 2
    }
    let verdict = budget.compare(json.read(fp"{pair[0]}")?, json.read(fp"{pair[1]}")?)
    print f"Budget: {verdict["verdict"].require(Str)?} {json.encode(verdict)?}"
    return if verdict["verdict"] == "regression" { 1 } else { 0 }
  }
  let path = e"BENCH_COMPARATOR_FILE" ?? "scripts/bench-comparator.json"
  let pin = json.read(fp"{path}")?.require(Comparator)?
  let all = registry()
  let label = f"{pin.name}@{pin.version}"
  if "--list" in argv {
    print "edit: runner selection checks; change: browser saves, CLI assembly, X export; scenario: paired comparator (manual Full only)."
    for w in all { print f"{w.tier}\t{w.area}\t{w.name}\t{w.purpose}\testimated seconds-minutes" }
    print f"comparator: {label} ({pin.path})"
    return 0
  }
  let tiers = options(argv, "tier")
  let tier = if tiers.is_empty() { "change" } else { tiers[0] }
  if tier == "edit" { edit()?; return 0 }
  let skips = options(argv, "skip")
  let selection = select(all, tier, options(argv, "workload"), options(argv, "area"), skips)
  if let Err(e) = selection { eprint (e.message); return 2 }
  let selected = selection?
  if "--dry-run" in argv {
    for w in selected {
      if w.area == Onefile {
        let prefix = if w.tier == Scenario { "" } else { "BENCH_ONEFILE_ONLY=1 " }
        let filter = if w.tier == Scenario { "" } else { f" -g 'perf {w.name}:'" }
        print f"{prefix}pnpm exec playwright test --config extension-onefile/playwright.perf.config.ts --workers=1{filter}"
      } else {
        print (driver(w.name, f".work/tmp/bench-<date>/{w.name}.json").join(" "))
      }
    }
    var excluded = ["Full (manual only)"]
    if Scenario not in [w.tier for w in selected] { excluded += [f"upstream comparison ({label})"] }
    excluded += [f"skip {name}" for name in skips]
    print f"Excluded: {excluded.join(", ")}"
    return 0
  }
  let host = preflight(selected, pin)?
  return 0 if "--check" in argv
  execute(selected, skips, tier, host, pin)
}

match start(args) {
  Ok(code) => exit code
  Err(e) => { eprint (e.message); exit 1 }
}
