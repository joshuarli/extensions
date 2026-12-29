##! Sample CPU and resident memory of the workload and its descendants.

type Row = {pid: Str, parent: Str, rss: Int, cpu: Float}
type Snapshot = {rss: Int, cpu: Float}

pure seconds(text: Str) -> Float {
  var total = 0.0
  for piece in text.split(":") { total = total * 60.0 + (piece.parse_float() ?? 0.0) }
  total
}

proc tree(pid: Int) -> Result[Snapshot, Error] {
  let reply = run.capture --text ps -A -o "pid=,ppid=,rss=,time="
  guard reply.status.ok else { fail "Cannot read process accounting" }
  var children: Map[List[Str]] = {}
  var rows: Map[Row] = {}
  for line in reply.stdout.lines() {
    let fields = rx"\S+".find(line)
    continue when fields.len() != 4
    let row = Row(pid: fields[0].text, parent: fields[1].text, rss: fields[2].text.parse_int()?, cpu: seconds(fields[3].text))
    rows[row.pid] = row
    children[row.parent] = (children.get(row.parent) ?? []) + [row.pid]
  }
  var pending = [f"{pid}"]
  var seen: Map[Bool] = {}
  var rss = 0
  var cpu = 0.0
  var index = 0
  while index < pending.len() {
    let id = pending[index]
    index += 1
    continue when id in seen or id not in rows
    seen[id] = true
    let row = rows[id]
    rss += row.rss
    cpu += row.cpu
    pending += children.get(id) ?? []
  }
  Snapshot(rss:, cpu:)
}

## Exit status, sample count and per-sample CPU seconds for the summary.
export type Outcome = {status: Int, count: Int, cost: Float?}

## Preserve each driver's work counts, adding CPU only when sampling succeeded.
export proc run_workload(name: Str, output: Path, argv: List[Str]) -> Result[Outcome, Error] {
  let file = output / f"{name}.json"
  let log = output / f"{name}.stderr"
  let started = time.monotonic()?
  let plan = process.command_argv(argv[0], argv, stderr: log)
  let launched = spawn plan
  let child = launched?
  var peak = 0
  var cpu = 0.0
  var code = 1
  var interval = 20ms
  while true {
    if let done = process.wait_timeout([child], interval)? {
      code = done.status.exit_code() ?? 1
      break
    }
    interval = 100ms
    if let Ok(snap) = tree(child.pid) {
      if snap.rss > peak { peak = snap.rss }
      if snap.cpu > cpu { cpu = snap.cpu }
    }
  }
  let wallMs = (time.monotonic()? - started) / 1000000
  let cpuSeconds = (cpu * 100.0).round()?.float() / 100.0
  let stderr = log.read_text()?.trim()
  let meta = {wallMs, cpuSeconds, peakRssKiB: peak, exitCode: code, stderr}
  (output / f"{name}.attribution.json").write_atomic(json.encode(meta)?)?
  if !file.exists()? { return Outcome(status: 1, count: 0, cost: null) }
  let raw = json.get(json.read(file)?, ["samples"])?.require(List[Map[Any]])?
  if raw.is_empty() { return Outcome(status: 1, count: 0, cost: null) }
  let cost = cpuSeconds / raw.len().float()
  let samples: List[Map[Any]] = collect {
    for item in raw {
      var sample = item
      sample["cpuSeconds"] = cost
      yield sample
    }
  }
  file.write_atomic(json.encode({name, samples})? + "\n")?
  Outcome(status: code, count: samples.len(), cost:)
}
