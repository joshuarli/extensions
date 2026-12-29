##! Decode archive command options for the Node host.

use arguments
use command as archive_command

proc options(words: List[Str]) -> Result[Unit, Error] {
  let command = if words.is_empty() { "" } else { words[0] }
  if command in ["", "-h", "--help"] or (command in ["dedup", "download"] and ("--help" in words or "-h" in words)) {
    print (json.encode({kind: "help"})?)
  } else if command in ["-v", "--version"] {
    print (json.encode({kind: "version"})?)
  } else if command == "dedup" {
    let parsed = arguments.parse(words[1..], ["out"], [], max_positionals: 0)?
    print (json.encode({kind: "dedup", out: parsed.values.get("out") ?? null})?)
  } else if command == "download" {
    print (archive_command.download(words[1..])?)
  } else {
    print (json.encode({kind: "usage", message: f"Unknown command \"{command}\"."})?)
  }
  Ok(())
}

if let Err(e) = options(args) {
  print (json.encode({kind: "invalid", message: e.message})?)
}
