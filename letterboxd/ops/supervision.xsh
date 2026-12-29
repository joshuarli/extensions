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

## Return the number of failures in the last hour and the final status.
export type Recent = {failures: Int, last: Str}
## Older launches may have failed within the same hour.
export proc recent(log: Path, now: Int) -> Result[Recent, Error] {
  let cutoff = timestamp(now - 3600000)?
  var failures = 0
  var last = ""
  if log.exists()? {
    for line in log.lines()? {
      if line.split(" ")[0] > cutoff and " failed(" in line { failures += 1 }
      last = line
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
