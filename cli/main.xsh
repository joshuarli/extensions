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

## A profile handle from @handle, a bare handle or an x.com profile URL.
pure x_handle(target: Str) -> Str? {
  let bare = rx"^@".replace(target, with: "")
  let path = if bare.starts_with("http") { rx"^https://x\.com(?:[/?#]|$)".replace(bare, with: "/") } else { "/" + bare }
  if !path.starts_with("/") { return null }
  let parts = path.split("?")[0].split("#")[0].split("/") |> where { . != "" }
  if parts.is_empty() or parts.len() > 2 or !rx"^[A-Za-z0-9_]{1,15}$".matches(parts[0]) { return null }
  if parts[0].lower() in ["i", "home", "explore", "search", "notifications", "messages", "bookmarks", "compose", "settings", "privacy", "tos", "login", "signup", "premium", "jobs", "communities", "lists", "verified-orgs", "about", "download"] { return null }
  if parts.len() == 1 or parts[1].lower() in ["with_replies", "reposts", "media", "articles", "likes", "highlights", "followers", "following", "affiliates"] { parts[0] } else { null }
}

let words = args[1..]
if let Ok(dir) = NATIVE.get(name) { launch(dir, words)? }
let command = if words.is_empty() { "" } else { words[0] }
let help = "--help" in words or "-h" in words
if name == "x" {
  if command == "discover" { launch("x-discovery", words[1..])? }
  if !help and command == "download" and words.len() > 1 and "self" not in words {
    launch("x-profile", words[1..])?
  }
  if command not in ["", "lists", "download"] and x_handle(command) != null {
    launch("x-archive", ["download"] + words)?
  }
  launch("x-archive", words)?
}
if name == "chatgpt" { launch("chatgpt", words)? }
eprint f"dl: unknown command \"{name}\""
io.write_stderr(USAGE)
exit 2
