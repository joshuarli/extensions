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

proc node_cli(script: Str, words: List[Str]) -> Result[Unit, Error] {
  let node = process.which("node")?
  unix.exec(process.command_argv(node, [node.display(), (root / script).display(), @words]))?
}

let words = args[1..]
if let Ok(dir) = NATIVE.get(name) { launch(dir, words)? }
let command = if words.is_empty() { "" } else { words[0] }
let help = "--help" in words or "-h" in words
if name == "x" {
  if command == "discover" {
    let discovery = words[1..]
    if !discovery.is_empty() and discovery[0] in ["collect", "enrich", "follow", "observe"] {
      if help { launch("x-discovery", ["--help"])? }
      node_cli("x-discovery-cli/src/cli.ts", discovery)?
    }
    launch("x-discovery", discovery)?
  }
  if command in ["--version", "-v"] {
    print "x-archive-cli 0.1.0"
    exit 0
  }
  if !help and command in ["lists", "download"] {
    if command == "download" and words.len() > 1 and "self" not in words {
      launch("x-profile", words[1..])?
    }
    if command == "lists" or words.len() > 1 { node_cli("x-archive-cli/src/cli.ts", words)? }
  }
  let usage = (root / "x-archive/usage.txt").read_text()?
  if command in ["", "--help", "-h", "lists", "download"] {
    if command == "download" and !help {
      eprint f"download needs at least one target: self, @handle, or a profile URL.\n\n{usage}"
      exit 2
    }
    io.write_stdout(usage)
    exit 0
  }
  eprint f"Unknown command \"{command}\".\n\n{usage}"
  exit 2
}
if name == "chatgpt" {
  if command == "download" and !help { node_cli("chatgpt-archive-cli/src/cli.ts", words)? }
  launch("chatgpt", words)?
}
eprint f"dl: unknown command \"{name}\""
io.write_stderr(USAGE)
exit 2
