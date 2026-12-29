##! Supervise the owner-authorized crawl, with bounded crash restarts.

use supervision
use interruption

let signals = interruption.open()?
defer interruption.finish(signals)
on SIGINT [fs, process, error] { interruption.stop(signals, "INT") }
on SIGTERM [fs, process, error] { interruption.stop(signals, "TERM") }

let ops = process.script_path()?.resolve()?.parent()
let root = ops.parent().parent()
let runner = root / "xsh/run"
let logs = root / ".work/tmp"
logs.mkdir(parents: true)?
let log = logs / "letterboxd-all-supervisor.log"
let lease = logs / "letterboxd-all-supervisor.lock"
let location = e"DL_ROOT" ?? "/Volumes/Sync/letterboxd"

let command = root / "letterboxd/main.xsh"
let call = process.command_argv(runner, [runner.display(), command.display(), "films", "--all", "--rate", "30"], cwd: root, env: {DL_ROOT: location}, stdout: logs / "letterboxd-all-crawl.out", stderr: logs / "letterboxd-all-crawl.err", stdout_append: true, stderr_append: true)
let lock = fs.lock(lease, nonblocking: true)?
defer { fs.unlock(lock) }
var attempt = 0
while true {
  attempt += 1
  supervision.event(log, f"attempt {attempt}")
  let result = process.run(call)?
  let code = result.exit_code() ?? 1
  let failures = supervision.recent(log, time.now())?.failures + 1
  match supervision.outcome(code, failures) {
    supervision.Complete => { supervision.event(log, "completed"); exit 0 }
    supervision.Rotate => supervision.event(log, "rotation restart")
    supervision.Backoff => {
      supervision.event(log, f"failed({code}); restarting in 30s")
      time.sleep(30s)
    }
    supervision.Stop => {
      supervision.event(log, f"failed({code}) CRASHLOOP recent-fails={failures}")
      exit 1
    }
  }
}
