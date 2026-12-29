##! Dispatch the collection host after validating the command locally.

use command
use execute
use interruption

let signals = interruption.open()?
defer interruption.finish(signals)
on SIGINT [fs, process, error] { interruption.stop(signals, "INT") }
on SIGTERM [fs, process, error] { interruption.stop(signals, "TERM") }

let folder = process.script_path()?.resolve()?.parent()
let usage = command.usage((folder / "usage.txt").read_text()?)?
let parsed = command.parse(args, usage)
if let Err(e) = parsed { eprint (e.message); exit 2 }
match parsed? {
  command.Help => io.write_stdout(usage)
  command.Version => print "x-archive-cli 0.1.0"
  command.Run(options) => {
    match execute.start(options, folder.parent()) {
      Ok(code) => exit code
      Err(e) => { eprint (e.message); exit 1 }
    }
  }
}
