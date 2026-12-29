##! Expose the parser for differential checks without executing a command.

use command

match command.parse(args) {
  Ok(result) => match result {
    command.Help => print (json.encode({kind: "help"})?)
    command.Version => print (json.encode({kind: "version"})?)
    command.Offline(_, options) => print (json.encode(options)?)
    command.Host(options) => print (json.encode(options)?)
  }
  Err(e) => { eprint (e.message); exit 2 }
}
