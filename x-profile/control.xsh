##! Interrupts, pauses and progress shared by every phase of a run.

## Stopped ends a phase on Ctrl-C or the time limit. Passing rejections may clear on retry.
## Silent means the page did not do what was awaited in time.
export error RunError = Stopped | Account | Quota(message: Str, wait_ms: Int) | Rejected(message: Str, passing: Bool) | Network | Silent | Malformed

## pace scales every pause in percent.
export type Run = {log: SqliteDb, started: Int, pace: Int, tty: Bool, limit_ms: Int}

const SIGNALS = ["INT", "TERM", "HUP"]
const NOTICE = "Stopping after the current page. Saved data is kept; re-running resumes. Ctrl-C again to force exit."

## Take over Ctrl-C and its kin and start the progress clock.
export proc start(pace: Int) -> Result[Run, Error] {
  unix.signal_setup(SIGNALS)
  let log = sqlite.memory()?
  let _ = log.execute("CREATE TABLE entries (text TEXT, at TEXT)")?
  let _ = log.execute("CREATE TABLE stopped (signal TEXT)")?
  let _ = log.execute("CREATE TABLE screen (line TEXT, at INTEGER)")?
  let _ = log.execute("INSERT INTO screen VALUES ('', 0)")?
  Run(log:, started: time.now(), pace:, tty: unix.isatty(2), limit_ms: 6 * 3600 * 1000)
}

## True once Ctrl-C arrived. The first call that sees it makes a second Ctrl-C fatal.
export proc interrupted(run_: Run) -> Result[Bool, Error] {
  return true if ! run_.log.query("SELECT 1 FROM stopped")?.rows.is_empty()
  let taken = unix.take_signals()?
  return false if taken.is_empty()
  for name in SIGNALS { process.set_signal_action(name, "default") }
  let _ = run_.log.execute("INSERT INTO stopped VALUES (?)", [taken[0]])?
  note(run_, NOTICE)
  eprint f"\n{NOTICE}"
  io.flush_stderr()
  true
}

## Fail when collection must end.
export proc check(run_: Run) -> Result[Unit, Error] {
  return Err(RunError.Stopped("Stopped by user.")) if interrupted(run_)
  return Err(RunError.Stopped("Stopped after six hours.")) if time.now() - run_.started > run_.limit_ms
  Ok(())
}

## Wait, checking for Ctrl-C.
export proc pause(run_: Run, ms: Int) -> Result[Unit, Error] {
  let end = time.now() + ms * run_.pace / 100
  while true {
    check(run_)
    let left = end - time.now()
    break when left <= 0
    time.sleep(time.millis(if left < 200 { left } else { 200 }))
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

## Keep a line for debug.json.
export proc note(run_: Run, text: Str) -> Result[Unit, Error] {
  let _ = run_.log.execute("INSERT INTO entries VALUES (?, ?)", [text, now()?])?
  Ok(())
}

## The last forty kept lines.
export proc notes(run_: Run) -> Result[List[Map[Any]], Error] {
  sqlite.rows(run_.log, "SELECT text, at FROM (SELECT rowid AS n, text, at FROM entries ORDER BY n DESC LIMIT 40) ORDER BY n")?
}

pure elapsed(ms: Int) -> Str {
  let seconds = ms / 1000
  if seconds < 60 { f"{seconds}s" } else { f"{seconds / 60}m{f"{seconds % 60 + 100}"[1..]}s" }
}

proc show(run_: Run, line: Str, final: Bool) {
  let last = run_.log.query("SELECT line FROM screen")?.rows[0][0].require(Str)?
  return Ok(()) if line == last and !final
  let _ = run_.log.execute("UPDATE screen SET line = ?, at = ?", [line, time.now()])?
  if run_.tty {
    let width = line.count_chars()
    let cut = if width > 90 { line[..90] } else { line + " ".repeat(90 - width)? }
    io.write_stderr("\r" + cut + (if final { "\n" } else { "" }))
  } else {
    io.write_stderr(line + "\n")
  }
  io.flush_stderr()
}

## Show a counter. A null total means it is not known.
export proc progress(run_: Run, phase: Str, done: Int, total: Int?, text: Str) -> Result[Unit, Error] {
  let at = run_.log.query("SELECT at FROM screen")?.rows[0][0].require(Int)?
  return Ok(()) if done > 0 and total != null and done < total and time.now() - at < 500
  let count = if total == null { f"{done}" } else if total <= 0 { f"{done}/{total}" } else {
    let percent = f"{(done * 200 + total) / (2 * total)}"
    f"{done}/{total} {" ".repeat(3 - percent.byte_len())?}{percent}%"
  }
  let suffix = if text == "" { "" } else { f" · {text}" }
  show(run_, f"{phase} {count} {elapsed(time.now() - run_.started)}{suffix}", false)
}

## Keep a line and show it as the state of a phase.
export proc say(run_: Run, phase: Str, text: Str) -> Result[Unit, Error] {
  note(run_, text)
  progress(run_, phase, 0, null, text)
}

## End the progress display.
export proc finish(run_: Run) -> Result[Unit, Error] { show(run_, "done", true) }
