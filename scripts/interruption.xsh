##! Preserve signal death after XSH has stopped owned processes and run cleanup.

## Signal hooks snapshot bindings but share the open connection with deferred work.
export proc open() -> Result[SqliteDb, Error] {
  let db = sqlite.memory()?
  let _ = db.execute("CREATE TABLE stopped (signal TEXT)")?
  db
}

## Record the first signal for the deferred exit.
export proc stop(db: SqliteDb, signal: Str) {
  let _ = db.execute("INSERT INTO stopped VALUES (?)", [signal])?
}

## Re-raise only after cleanup. The runner absorbs self-signals while hooks are armed.
export proc finish(db: SqliteDb) {
  let rows = db.query("SELECT signal FROM stopped")?.rows
  return Ok(()) when rows.is_empty()
  let signal = rows[0][0].require(Str)?
  eprint "Interrupted. Completed files are kept. Re-run to retry."
  io.flush_stderr()
  process.set_signal_action(signal, "default")
  unix.exec(process.command_argv("kill", ["kill", "-s", signal, f"{process.current_pid()?}"]))
}

## Forget any recorded signal so the deferred exit stays an ordinary exit.
export proc clear(db: SqliteDb) {
  let _ = db.execute("DELETE FROM stopped")?
}

## The first signal recorded, if any.
export proc stopped(db: SqliteDb) -> Result[Str?, Error] {
  let rows = db.query("SELECT signal FROM stopped LIMIT 1")?.rows
  if rows.is_empty() { Ok(null) } else { rows[0][0].require(Str?) }
}
