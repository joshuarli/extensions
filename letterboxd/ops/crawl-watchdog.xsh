##! Report crawl progress failures and take consistent local backups.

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

let events = logs / "letterboxd-watchdog-events.log"
let progress = logs / "letterboxd-all-crawl.err"
let database = fp"{location}/letterboxd/letterboxd.sqlite"
let count_script = ops / "film-count.xsh"
let copy_script = ops / "sqlite-backup.xsh"
let lock = fs.lock(logs / "letterboxd-watchdog.lock", nonblocking: true)?
defer { fs.unlock(lock) }

proc size(path: Path) -> Int {
  if let Ok(info) = path.metadata() { info.size } else { 0 }
}

proc backup() -> Result[Bool, Error] {
  let dir = database.parent()
  let free = run.text df -kP $dir
  let row = rx"\S+".find(free.lines()[1])
  if row.len() < 4 { fail "unknown disk space" }
  let available = row[3].text.parse_int()? * 1024
  let bytes = size(database)
  let need = supervision.budget(bytes)
  if available < need {
    supervision.event(events, f"BACKUP-SKIPPED free={available} need={need} db={bytes}")
    return false
  }
  let copy = fp"{database}.backup"
  let result = run.capture --text $runner $copy_script $database $copy
  if !result.status.ok { fail "SQLite backup failed" }
  true
}

var previous = -1
var stall = 0
var last_backup = 0
while true {
  time.sleep(600s)
  let now = time.now()
  let state = supervision.recent(log, now)?
  let films = run.capture --text $runner $count_script $database
  let count = if films.status.ok { films.stdout.trim() } else { "-1" }
  if state.last == supervision.Completed {
    supervision.event(events, f"COMPLETE count={count}")
    exit 0
  }
  if state.last == supervision.CrashLoop {
    supervision.event(events, f"CRASHLOOP recent-fails={state.failures} count={count}")
    exit 0
  }
  if !supervision.running(lease)? {
    supervision.event(events, f"SUPERVISOR-DEAD count={count} fails={state.failures}")
    exit 0
  }
  let current = size(progress)
  stall = supervision.stalls(previous, current, stall)
  previous = current
  if stall >= 3 {
    supervision.event(events, f"STALLED logsize={current} count={count} fails={state.failures}")
    exit 0
  }
  if now - last_backup >= 7200000 {
    match backup() {
      Ok(done) => if done { last_backup = now }
      Err(e) => supervision.event(events, f"BACKUP-SKIPPED {e.message}")
    }
  }
}
