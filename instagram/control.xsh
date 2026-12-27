##! Interrupts, pacing and progress for one command run.

use failures

## pace scales every pause in percent.
export type Run = {log: SqliteDb, started: Int, pace: Int, tty: Bool}

const SIGNALS = ["INT"]
const INTERRUPT = "Stopping after the current post or media file. Saved data is kept; re-running resumes. Ctrl-C again to force exit."

## Take over Ctrl-C and start the progress clock.
export proc start(pace: Int) -> Result[Run, Error] {
  unix.signal_setup(SIGNALS)?
  let log = sqlite.memory()?
  let _ = log.execute("CREATE TABLE entries (text TEXT, at TEXT)")?
  let _ = log.execute("CREATE TABLE stopped (signal TEXT)")?
  let _ = log.execute("CREATE TABLE screen (line TEXT, at INTEGER, last_at INTEGER)")?
  let _ = log.execute("INSERT INTO screen VALUES ('', 0, 0)")?
  Run(log:, started: time.now(), pace:, tty: unix.isatty(2))
}

## True once Ctrl-C arrived. The first call restores the default action so a second kills at once.
export proc interrupted(run_: Run) -> Result[Bool, Error] {
  return true if ! run_.log.query("SELECT 1 FROM stopped")?.rows.is_empty()
  let taken = unix.take_signals()?
  return false if taken.is_empty()
  for name in SIGNALS { process.set_signal_action(name, "default") }
  let _ = run_.log.execute("INSERT INTO stopped VALUES (?)", [taken[0]])?
  eprint f"\n{INTERRUPT}"
  io.flush_stderr()
  true
}

## Fail when collection must end.
export proc check(run_: Run) -> Result[Unit, Error] {
  return Err(failures.Failure.Stopped(message: "Stopped by user.", operation: "session")) if interrupted(run_)
  Ok(())
}

## Wait, checking for Ctrl-C. Milliseconds scale by pace.
export proc pause(run_: Run, ms: Int) -> Result[Unit, Error] {
  let end = time.now() + ms * run_.pace / 100
  while true {
    check(run_)?
    let left = end - time.now()
    break when left <= 0
    time.sleep(time.millis(if left < 50 { left } else { 50 }))
  }
  Ok(())
}

## End this process by the signal that stopped it, so callers see an interrupt.
export proc die(run_: Run) -> Result[Unit, Error] {
  io.flush_stderr()
  let name = run_.log.query("SELECT signal FROM stopped")?.rows[0][0].require(Str)?
  process.kill(process.current_pid()?, name)
  time.sleep(5s)
  Ok(())
}

## The current time as in JavaScript's toISOString.
export proc now() -> Result[Str, Error] { iso(time.now()) }

## Milliseconds since 1970 as in JavaScript's toISOString.
export proc iso(ms: Int) -> Result[Str, Error] {
  let fraction = f"{ms % 1000 + 1000}"[1..]
  time.format_ms(ms, "%Y-%m-%dT%H:%M:%S", utc: true)? + f".{fraction}Z"
}

## Keep a progress line.
export proc note(run_: Run, text: Str) -> Result[Unit, Error] {
  let _ = run_.log.execute("INSERT INTO entries VALUES (?, ?)", [text, now()?])?
  Ok(())
}

pure elapsed(ms: Int) -> Str {
  let seconds = ms / 1000
  if seconds < 60 { f"{seconds}s" } else { f"{seconds / 60}m{f"{seconds % 60 + 100}"[1..]}s" }
}

## Show a counter. A null total means it is not known.
export proc progress(run_: Run, phase: Str, done: Int, total: Int?, text: Str) -> Result[Unit, Error] {
  let screen = run_.log.query("SELECT line, at, last_at FROM screen")?.rows[0]
  let last = screen[0].require(Str)?
  let last_at = screen[2].require(Int)?
  let now_ms = time.now()
  return Ok(()) if done > 0 and total != null and now_ms - last_at < 500
  let count = if total == null { f"{done}" } else { f"{done}/{total}" }
  let percent = if total == null or total <= 0 { "" } else {
    var value = (done * 200 + total) / (2 * total)
    if value > 100 { value = 100 }
    let digits = f"{value}"
    let padded = if digits.byte_len() == 1 { "  " + digits } else if digits.byte_len() == 2 { " " + digits } else { digits }
    f" {padded}%"
  }
  let suffix = if text == "" { "" } else { f" · {text}" }
  let line = f"{phase} {count}{percent} {elapsed(now_ms - run_.started)}{suffix}"
  return Ok(()) if line == last
  let _ = run_.log.execute("UPDATE screen SET line = ?, at = ?, last_at = ?", [line, now_ms, now_ms])?
  if run_.tty {
    let width = line.count_chars()
    let cut = if width > 90 { line[..90] } else { line + " ".repeat(90 - width)? }
    io.write_stderr("\r" + cut)
  } else {
    io.write_stderr(line + "\n")
  }
  io.flush_stderr()
  Ok(())
}

## Keep a line and show it as the state of a phase.
export proc say(run_: Run, phase: Str, text: Str) -> Result[Unit, Error] {
  note(run_, text)?
  progress(run_, phase, 0, null, text)
}

## End the progress display.
export proc finish(run_: Run, text: Str) -> Result[Unit, Error] {
  let _ = run_.log.execute("UPDATE screen SET line = '', at = 0, last_at = 0")?
  if run_.tty {
    let cut = if text.count_chars() > 90 { text[..90] } else { text + " ".repeat(90 - text.count_chars())? }
    io.write_stderr("\r" + cut + "\n")
  } else {
    io.write_stderr(text + "\n")
  }
  io.flush_stderr()
  Ok(())
}
