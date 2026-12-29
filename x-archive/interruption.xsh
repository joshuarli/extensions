##! Preserve signal death after a child run has settled.

## Signal hooks snapshot bindings but share the open connection with deferred work.
export proc open() -> Result[SqliteDb, Error] {
  let db = sqlite.memory()?
  let _ = db.execute("CREATE TABLE stopped (signal TEXT)")?
  db
}

## Record the first signal. A second one ends the wait at once.
export proc stop(db: SqliteDb, signal: Str) {
  let rows = db.query("SELECT COUNT(*) FROM stopped")?.rows
  if (rows[0][0].require(Int)?) > 0 {
    process.set_signal_action(signal, "default")
    unix.exec(process.command_argv("kill", ["kill", "-s", signal, f"{process.current_pid()?}"]))
  }
  let _ = db.execute("INSERT INTO stopped VALUES (?)", [signal])?
}

## The first signal recorded while a child ran, if any.
export proc stopped(db: SqliteDb) -> Result[Str?, Error] {
  let rows = db.query("SELECT signal FROM stopped LIMIT 1")?.rows
  if rows.is_empty() { Ok(null) } else { rows[0][0].require(Str?) }
}

## Re-raise a signal recorded outside a child wait. The child prints its own stop message.
export proc finish(db: SqliteDb) {
  if let signal = stopped(db)? { reraise(signal) }
  Ok(())
}

## Die by a signal once the child that received it has settled.
export proc reraise(signal: Str) {
  process.set_signal_action(signal, "default")
  unix.exec(process.command_argv("kill", ["kill", "-s", signal, f"{process.current_pid()?}"]))
}
