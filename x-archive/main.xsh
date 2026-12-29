##! Dispatch the collection host after validating the command locally.

use command

let folder = process.script_path()?.resolve()?.parent()
let usage = command.usage((folder / "usage.txt").read_text()?)?
let parsed = command.parse(args, usage)
if let Err(e) = parsed { eprint (e.message); exit 2 }
match parsed? {
  command.Help => io.write_stdout(usage)
  command.Version => print "x-archive-cli 0.1.0"
  command.Run(options) => {
    let node = process.which("node")?
    let host = folder.parent() / "x-archive-cli/src/main.ts"
    unix.exec(process.command_argv(node, [node.display(), host.display(), options]))?
  }
}
