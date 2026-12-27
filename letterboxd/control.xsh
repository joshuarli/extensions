##! Stop signals, pauses and timestamps shared across a run.

## A run's signal state and pacing.
export type Run = {log: SqliteDb, pace: Int}

const SIGNALS = ["INT", "TERM", "HUP", "QUIT"]
const NOTICE = "Stopping after the current film. Saved metadata is kept; re-running resumes. Another stop signal forces exit."

## Take over stop signals and start the run record.
export proc start(pace: Int) -> Result[Run, Error] {
  match unix.signal_setup(SIGNALS) {
    Ok(_) => ()
    Err(_) => ()
  }
  let log = sqlite.memory()?
  let _ = log.execute("CREATE TABLE stopped (signal TEXT)")?
  Ok(Run(log:, pace:))
}

## True once a stop signal arrived.
export proc interrupted(run_: Run) -> Result[Bool, Error] {
  let stored = run_.log.query("SELECT signal FROM stopped")?.rows
  let taken = unix.take_signals()?
  if !stored.is_empty() {
    if !taken.is_empty() {
      let original = stored[0][0].require(Str)?
      io.flush_stderr()
      let _ = process.set_signal_action(original, "default")
      let _ = process.kill(process.current_pid()?, original)
      time.sleep(5s)
    }
    return true
  }
  if taken.is_empty() { return false }
  let first = taken[0]
  let _ = run_.log.execute("INSERT INTO stopped VALUES (?)", [first])?
  eprint f"\n{NOTICE}"
  io.flush_stderr()
  if taken.len() > 1 {
    let _ = process.set_signal_action(first, "default")
    let _ = process.kill(process.current_pid()?, first)
    time.sleep(5s)
  }
  true
}

## Fail when the run must stop.
export proc check(run_: Run) -> Result[Unit, Error] {
  if interrupted(run_)? { fail "Stopped by user." }
  Ok(())
}

## Wait, checking for stop signals.
export proc pause(run_: Run, ms: Int) -> Result[Unit, Error] {
  let end = time.now() + ms * run_.pace / 100
  while true {
    check(run_)?
    let left = end - time.now()
    break when left <= 0
    time.sleep(time.millis(if left < 200 { left } else { 200 }))
  }
  Ok(())
}

## End the process with the signal that stopped it.
export proc die(run_: Run) -> Result[Unit, Error] {
  io.flush_stderr()
  let row = run_.log.query("SELECT signal FROM stopped")?.rows[0][0].require(Str)?
  let _ = process.set_signal_action(row, "default")
  let _ = process.kill(process.current_pid()?, row)
  time.sleep(5s)
  Ok(())
}

## Write one status line to stderr.
export proc status_line(text: Str) -> Result[Unit, Error] {
  eprint $text
  io.flush_stderr()
  Ok(())
}

## The current time as an ISO timestamp.
export proc now() -> Result[Str, Error] { iso(time.now()) }

## An epoch millisecond timestamp as JavaScript's toISOString.
export proc iso(ms: Int) -> Result[Str, Error] {
  let fraction = f"{ms % 1000 + 1000}"[1..]
  time.format_ms(ms, "%Y-%m-%dT%H:%M:%S", utc: true)? + f".{fraction}Z"
}
