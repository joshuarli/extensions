use command

let usage = command.usage((process.script_path()?.resolve()?.parent() / "usage.txt").read_text()?)?
match command.parse(args, usage) {
  Ok(result) => match result {
    command.Help => print (json.encode({kind: "help"})?)
    command.Version => print (json.encode({kind: "version"})?)
    command.Run(options) => print $options
  }
  Err(e) => { eprint (e.message); exit 2 }
}
