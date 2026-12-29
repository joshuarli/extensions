##! One-line stderr progress with the host reporter's format.

## Progress state for one run.
export type Reporter = {started: Int, last_at: Int, last_line: Str, tty: Bool}

## Start a reporter anchored at the current time.
export proc create() -> Reporter {
  Reporter(started: time.now(), last_at: 0, last_line: "", tty: unix.isatty(2))
}

pure duration(ms: Int) -> Str {
  let seconds = ms / 1000
  if seconds < 60 { return f"{seconds}s" }
  let rest = seconds % 60
  let padded = if rest < 10 { "0" + f"{rest}" } else { f"{rest}" }
  f"{seconds / 60}m{padded}s"
}

pure percent(done: Int, total: Int?) -> Str {
  if let value = total {
    if value <= 0 { return "" }
    var points = done * 100 / value
    if points > 100 { points = 100 }
    let text = f"{points}"
    return " " + " ".repeat(3 - text.count_chars())? + text
  }
  ""
}

pure line(phase: Str, done: Int, total: Int?, note: Str?, elapsed_ms: Int) -> Str {
  var count = f"{done}"
  if let value = total { count = f"{done}/{value}" }
  var suffix = ""
  if let text = note { suffix = " · " + text }
  f"{phase} {count}{percent(done, total)} {duration(elapsed_ms)}{suffix}"
}

proc emit(reporter: Reporter, text: Str) {
  if reporter.tty {
    var clipped = text
    if clipped.count_chars() > 90 { clipped = clipped[..90] }
    io.write_stderr("\r" + clipped + " ".repeat(90 - clipped.count_chars())?)
  } else {
    io.write_stderr(text + "\n")
  }
  io.flush_stderr()
}

## Record one progress report and return the updated reporter.
export proc update(reporter: Reporter, phase: Str, done: Int, total: Int?, note: Str?) -> Reporter {
  let now = time.now()
  if total != null and done > 0 and now - reporter.last_at < 500 { return reporter }
  let text = line(phase, done, total, note, now - reporter.started)
  if text == reporter.last_line { return reporter }
  emit(reporter, text)
  Reporter(started: reporter.started, last_at: now, last_line: text, tty: reporter.tty)
}

## Close the reporter with a final line.
export proc finish(reporter: Reporter, message: Str?) {
  emit(reporter, message ?? "done")
}
