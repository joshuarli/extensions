##! Monitor one locally supervised Letterboxd crawl.

## Supervisor outcome after the child has exited.
export enum Action { Complete, Rotate, Backoff, Stop }

## Planned rotations do not spend the rolling crash budget.
export pure outcome(code: Int, failures: Int) -> Action {
  if code == 0 { Complete } else if code == 42 { Rotate } else if failures >= 3 { Stop } else { Backoff }
}

## Timestamp format shared with existing supervisor logs.
export proc timestamp(milliseconds: Int) -> Result[Str, Error] {
  time.format_ms(milliseconds, "%Y-%m-%dT%H:%M:%SZ", utc: true)
}

## Append without truncating the history of prior launches.
export proc event(path: Path, message: Str) {
  let now = timestamp(time.now())?
  run printf "%s %s\n" $now $message >> $path
}

## Whether this supervisor owns the crawl. Other crawls must never receive signals.
export proc running(path: Path) -> Result[Bool, Error] {
  let probe = fs.lock(path, nonblocking: true)
  if let Err(e) = probe { return true when e is WouldBlock }
  fs.unlock(probe?)
  false
}

## Terminal events recognized in existing supervisor logs.
export enum State { Running, Completed, CrashLoop }
## The last event and failure count in the rolling window.
export type Recent = {failures: Int, last: State}
## Older launches may have failed within the same hour.
export proc recent(log: Path, now: Int) -> Result[Recent, Error] {
  let cutoff = timestamp(now - 3600000)?
  var failures = 0
  var last: State = Running
  if log.exists()? {
    for line in log.lines()? {
      let parts = line.split(" ", maxsplit: 1)
      continue when parts.len() != 2
      let message = parts[1]
      let failed = rx"^failed\([0-9]+\)(;| |$)".matches(message)
      if parts[0] > cutoff and failed { failures += 1 }
      last = if message == "completed" { Completed } else if failed and " CRASHLOOP " in message { CrashLoop } else { Running }
    }
  }
  Recent(failures:, last:)
}

## Empty samples in a row since the last change in the progress log.
export pure stalls(before: Int, after: Int, prior: Int) -> Int {
  if before == after { prior + 1 } else { 0 }
}

## Require room for a new full backup, WAL growth and a reserve.
export pure budget(size: Int) -> Int { size * 2 + 268435456 }
