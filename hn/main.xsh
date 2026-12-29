use command

# Hooks get a snapshot of local variables. The connection stays shared with cleanup.
let signals = sqlite.memory()?
let _ = signals.execute("CREATE TABLE stopped (signal TEXT)")?
proc finish() {
  let rows = signals.query("SELECT signal FROM stopped")?.rows
  return Ok(()) when rows.is_empty()
  let signal = rows[0][0].require(Str)?
  eprint "Interrupted. Complete archives are kept. Re-run to retry."
  io.flush_stderr()
  process.set_signal_action(signal, "default")
  # XSH absorbs self-signals while a hook is armed, including in cleanup.
  unix.exec(process.command_argv("kill", ["kill", "-s", signal, f"{process.current_pid()?}"]))
}
defer finish()
on SIGINT [fs, process, error] {
  let _ = signals.execute("INSERT INTO stopped VALUES ('INT')")?
  exit 130
}
on SIGTERM [fs, process, error] {
  let _ = signals.execute("INSERT INTO stopped VALUES ('TERM')")?
  exit 143
}

exit command.start(args)?
