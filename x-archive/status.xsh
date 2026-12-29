##! Bounded in-memory status log shared by collection phases.

use progress

## One status entry.
export type Entry = {text: Str, at: Str}

proc now_iso() -> Result[Str, Error] {
  time.format_ms(time.now(), "%Y-%m-%dT%H:%M:%S.000Z", utc: true)
}

## Open an empty status log.
export proc open() -> Result[SqliteDb, Error] {
  let db = sqlite.memory()?
  let _ = db.execute("CREATE TABLE entries (text TEXT, at TEXT)")?
  db
}

## Append one entry, keeping only the newest forty.
export proc add(log: SqliteDb, text: Str) -> Result[Unit, Error] {
  let _ = log.execute("INSERT INTO entries VALUES (?, ?)", [text, now_iso()?])?
  let _ = log.execute("DELETE FROM entries WHERE rowid IN (SELECT rowid FROM entries ORDER BY rowid LIMIT -1 OFFSET 40)")?
  Ok(())
}

## Record a phase message and show it as progress.
export proc say(log: SqliteDb, reporter: progress.Reporter, phase: Str, text: Str) -> Result[progress.Reporter, Error] {
  add(log, text)?
  progress.update(reporter, phase, 0, null, text)
}

## Record a report. Pauses and restarts also reach stderr.
export proc report(log: SqliteDb, text: Str) -> Result[Unit, Error] {
  add(log, text)?
  if text.starts_with("X request paused after ") or "restarting the scan" in text {
    io.write_stderr(text + "\n")
    io.flush_stderr()
  }
  Ok(())
}

## The recorded entries in order.
export proc list(log: SqliteDb) -> Result[List[Entry], Error] {
  [Entry(text: row[0].require(Str)?, at: row[1].require(Str)?) for row in log.query("SELECT text, at FROM entries ORDER BY rowid")?.rows]
}
