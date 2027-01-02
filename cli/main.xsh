use route

const USAGE = """dl — download and archive web content

Usage:
  dl <url> [options]
  dl <command> [args...]

A URL picks its command: YouTube videos and playlists, X and Instagram
profiles, Instagram posts, Letterboxd films, Hacker News discussions and
ChatGPT chats. Any other page is saved with onefile. Options go to that
command; `dl <url> --help` shows them.

  dl https://youtu.be/ID                 best video up to 1080p, as MP4
  dl https://youtu.be/ID --audio         best audio
  dl https://youtu.be/ID --transcript    transcript on stdout

Commands:
  x           archive X bookmarks, likes and profiles
  onefile     save a page as a .u.zip.html archive
  youtube     fetch a YouTube transcript, video, audio or playlist
  chatgpt     archive ChatGPT conversations
  ig          archive Instagram posts, reels and saved collections
  letterboxd  archive public Letterboxd film metadata
  oedo        research Oedo Antique Market photos and vendors
  hn          archive a Hacker News discussion
  resolve     bypass an ad link through bypass.vip (Helium CDP, human handoff)
  apple-notes copy Apple Notes into Tansu once
  help        show this help

DL_ROOT sets the download root for chatgpt, ig, letterboxd, onefile, x and YouTube downloads (default ~/.local/share/dl).

Run `dl <command> --help` for a command's options.
"""
const NATIVE: Map[Str] = {onefile: "onefile", ig: "instagram", letterboxd: "letterboxd", oedo: "oedo-researcher", hn: "hn", youtube: "youtube", resolve: "resolve", "apple-notes": "apple-notes"}

let root = process.script_path()?.resolve()?.parent().parent()
if args.is_empty() or args[0] in ["", "help", "--help", "-h"] {
  io.write_stdout(USAGE)
  exit 0
}
var name = args[0]
var words = args[1..]
if name in ["--version", "-v"] {
  print "dl 0.1.0"
  exit 0
}

proc launch(dir: Str, words: List[Str]) -> Result[Unit, Error] {
  let runner = root / "xsh/run"
  unix.exec(process.command_argv(runner, [runner.display(), (root / dir / "main.xsh").display(), @words]))?
}

let target = route.choose(name, words)
if target != null {
  name = target.name
  words = target.words
  eprint f"dl: using {name}"
}
if let Ok(dir) = NATIVE.get(name) { launch(dir, words)? }
let command = if words.is_empty() { "" } else { words[0] }
let help = "--help" in words or "-h" in words
if name == "x" {
  if command == "discover" { launch("x-discovery", words[1..])? }
  if !help and command == "download" and words.len() > 1 and "self" not in words {
    launch("x-profile", words[1..])?
  }
  if !help and command == "post" and words.len() > 1 {
    launch("x-profile", words[1..])?
  }
  if (command.starts_with("@") or "://" in command) and route.x_handle(command) != null {
    launch("x-archive", ["download"] + words)?
  }
  launch("x-archive", words)?
}
if name == "chatgpt" { launch("chatgpt", words)? }
eprint f"dl: unknown command \"{name}\""
io.write_stderr(USAGE)
exit 2
