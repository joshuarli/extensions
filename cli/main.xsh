const USAGE = """dl — download and archive web content

Usage:
  dl <command> [args...]

Commands:
  x           archive X bookmarks, likes and profiles
  onefile     save a page as a .u.zip.html archive
  youtube     fetch a YouTube transcript or SRT
  chatgpt     archive ChatGPT conversations
  ig          archive Instagram posts, reels and saved collections
  letterboxd  archive public Letterboxd film metadata
  oedo        research Oedo Antique Market photos and vendors
  hn          archive a Hacker News discussion
  apple-notes copy Apple Notes into Tansu once
  help        show this help

DL_ROOT sets the download root for chatgpt, ig, letterboxd, onefile, and x (default ~/.local/share/dl).

Run `dl <command> --help` for a command's options.
"""
const NATIVE: Map[Str] = {onefile: "onefile", ig: "instagram", letterboxd: "letterboxd", oedo: "oedo-researcher", hn: "hn", youtube: "youtube", "apple-notes": "apple-notes"}

let root = process.script_path()?.resolve()?.parent().parent()
if args.is_empty() or args[0] in ["", "help", "--help", "-h"] {
  io.write_stdout(USAGE)
  exit 0
}
let name = args[0]
if name in ["--version", "-v"] {
  print "dl 0.1.0"
  exit 0
}

proc launch(dir: Str, words: List[Str]) -> Result[Unit, Error] {
  let runner = root / "xsh/run"
  unix.exec(process.command_argv(runner, [runner.display(), (root / dir / "main.xsh").display(), @words]))?
}

if let Ok(dir) = NATIVE.get(name) {
  launch(dir, args[1..])?
}
if name == "x" and args.len() >= 2 and args[1] == "discover" and (args.len() == 2 or args[2] in ["report", "track", "bootstrap", "derive", "--help", "-h", "--version", "-v"]) {
  launch("x-discovery", args[2..])?
}
if name == "x" and args.len() > 2 and args[1] == "download" and "self" not in args and "--help" not in args and "-h" not in args {
  launch("x-profile", args[2..])?
}
if name == "chatgpt" and (args.len() == 1 or args[1] in ["dedup", "--help", "-h", "--version", "-v"]) {
  launch("chatgpt", args[1..])?
}
if name in ["x", "chatgpt"] {
  let node = process.which("node")?
  let script = if name == "x" { "x-archive-cli/src/cli.ts" } else { "chatgpt-archive-cli/src/cli.ts" }
  unix.exec(process.command_argv(node, [node.display(), (root / script).display(), @args[1..]]))?
}
eprint f"dl: unknown command \"{name}\""
io.write_stderr(USAGE)
exit 2
