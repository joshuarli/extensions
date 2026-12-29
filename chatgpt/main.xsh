use arguments
use command as archive_command
use dedup
use interruption

let signals = interruption.open()?
defer interruption.finish(signals)
on SIGINT [fs, process, error] { interruption.stop(signals, "INT") }
on SIGTERM [fs, process, error] { interruption.stop(signals, "TERM") }

proc output_dir(words: List[Str]) -> Result[Path, Error] {
  let parsed = arguments.parse(words, ["out"], [], max_positionals: 0)?
  let override = parsed.values.get("out") ?? e"CHATGPT_ARCHIVE_DOWNLOADS" ?? ""
  if override != "" { return fp"{override}" }
  let root = e"DL_ROOT" ?? ""
  if root != "" { fp"{root}/chatgpt" } else { fp"{e"HOME"?}/.local/share/dl/chatgpt" }
}

if !args.is_empty() and args[0] == "dedup" and ("--help" in args or "-h" in args) {
  let help = r"""dl chatgpt dedup — rebuild the local conversation indexes offline

Usage:
  dl chatgpt dedup [--out DIR]

Options:
  --out DIR   root containing chatgpt-* account folders
  --help, -h  show this help

Example:
  dl chatgpt dedup --out ./archive

The default root is CHATGPT_ARCHIVE_DOWNLOADS or $DL_ROOT/chatgpt.
The command leaves records.jsonl untouched and quarantines invalid lines."""
  print $help
  exit 0
}
if args.is_empty() or args[0] in ["", "--help", "-h"] or (args[0] == "download" and ("--help" in args or "-h" in args)) {
  io.write_stdout(archive_command.usage(true)?)
  exit 0
}
if args[0] in ["--version", "-v"] {
  print "chatgpt-archive-cli 0.1.0"
  exit 0
}
if args[0] == "download" {
  let options = archive_command.download(args[1..])
  if let Err(e) = options { eprint (e.message); exit 2 }
  let node = process.which("node")?
  let host = process.script_path()?.resolve()?.parent().parent() / "chatgpt-archive-cli/src/main.ts"
  unix.exec(process.command_argv(node, [node.display(), host.display(), options?]))?
}
if args[0] != "dedup" {
  eprint f"Unknown command \"{args[0]}\".\n\n{archive_command.usage(true)?}"
  exit 2
}
let root = output_dir(args[1..])
if let Err(e) = root { eprint (e.message); exit 2 }
match dedup.run_offline(root?) {
  Ok(code) => exit code
  Err(e) => { eprint f"chatgpt-archive dedup failed: {e.message}"; exit 1 }
}
