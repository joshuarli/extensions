use arguments
use explode
use repack
use save

# Hooks get a snapshot of local variables. The connection stays shared with cleanup.
let signals = sqlite.memory()?
let _ = signals.execute("CREATE TABLE stopped (signal TEXT)")?
proc finish() {
  let rows = signals.query("SELECT signal FROM stopped")?.rows
  return Ok(()) when rows.is_empty()
  let signal = rows[0][0].require(Str)?
  eprint "Interrupted. Complete archives are kept. Re-run to retry."
  io.flush_stderr()
  process.set_signal_action(signal, "default")
  # XSH absorbs self-signals while a hook is armed, including in cleanup.
  unix.exec(process.command_argv("kill", ["kill", "-s", signal, f"{process.current_pid()?}"]))
}
defer finish()
on SIGINT [fs, process, error] {
  let _ = signals.execute("INSERT INTO stopped VALUES ('INT')")?
}
on SIGTERM [fs, process, error] {
  let _ = signals.execute("INSERT INTO stopped VALUES ('TERM')")?
}

proc start(argv: List[Str]) -> Int {
  if argv.is_empty() or "--help" in argv or "-h" in argv {
    let help = "onefile — save a web page as a self-extracting archive\n\nUsage:\n  dl onefile <url> [options]\n  dl onefile save <url> [options]\n  dl onefile explode <archive> [--out DIR]\n  dl onefile repack <archive> [--out DIR] [--portable]\n\nSave options:\n  --out DIR  output directory (ONEFILE_OUT; default $DL_ROOT/onefile)\n  --backend helium|bctl  browser backend (ONEFILE_BACKEND; default helium)\n  --session NAME  bctl session (ONEFILE_SESSION; default onefile)\n  --cdp-url URL  attach to CDP (ONEFILE_CDP_URL; default http://127.0.0.1:9222)\n  --portable  write one .portable.html that opens without a local server (about a third larger)\n  --help, -h  show help\n  --version, -v  show version\n\nExplode options:\n  --out DIR  directory for the exported folder (default: the archive's directory)\n\nRepack options:\n  --out DIR  output directory (default: the archive's directory)\n  --portable  write the inline single-file layout instead of the appended one\n\nExamples:\n  pnpm dl onefile save https://example.com/ --out ./saved\n  pnpm dl onefile save https://example.com/ --portable\n  pnpm dl onefile explode \"./saved/Example.u.zip.html\"\n  pnpm dl onefile repack \"./saved/Example.u.zip.html\" --portable"
    print $help
    return 0
  }
  if argv.len() == 1 and argv[0] in ["--version", "-v"] {
    print "onefile 0.1.0"
    return 0
  }
  let command = if argv[0] in ["save", "explode", "repack"] { argv[0] } else if net.parse_url(argv[0]) is Ok(_) and (net.parse_url(argv[0])?.scheme in ["http", "https"]) { "save" } else { "" }
  if command == "" {
    eprint f"onefile: Unknown command: {argv[0]}\nTry onefile --help."
    return 2
  }
  let words = if command == "save" and argv[0] not in ["save"] { argv } else { argv[1..] }
  let flags = if command != "explode" { ["portable"] } else { [] }
  let values = if command == "save" { ["out", "backend", "session", "cdp-url"] } else { ["out"] }
  let parsed = arguments.parse(words, values, flags)
  if let Err(e) = parsed {
    eprint f"onefile: {e.message}\nTry onefile --help."
    return 2
  }
  let options = parsed?
  if command == "save" {
    let address = if options.positional.is_empty() { "" } else { options.positional[0] }
    let url = net.parse_url(address)
    let backend = options.values.get("backend") ?? e"ONEFILE_BACKEND" ?? "helium"
    if address == "" or url is Err(_) or url?.scheme not in ["http", "https"] or url?.username != "" or url?.password != "" {
      let issue = if address == "" { "Missing URL for save" } else { f"Invalid HTTP(S) URL: {address}" }
      eprint f"onefile: {issue}\nTry onefile --help."
      return 2
    }
    if backend not in ["helium", "bctl"] {
      eprint f"onefile: Unknown backend: {backend}\nTry onefile --help."
      return 2
    }
    match save.write(url?.href, backend, options.values, "portable" in options.flags) {
      Ok(page) => { print (page.display()); return 0 }
      Err(e) => { eprint f"onefile: {e.message}"; return 1 }
    }
  }
  if options.positional.is_empty() {
    eprint f"onefile: Missing archive path for {command}\nTry onefile --help."
    return 2
  }
  let file = path.absolute(fp"{options.positional[0]}")?
  let out = path.absolute(fp"{options.values.get("out") ?? file.parent().display()}")?
  let written = if command == "explode" { explode.write(file, out) } else { repack.write(file, out, "portable" in options.flags) }
  match written {
    Ok(page) => { print (page.display()); return 0 }
    Err(e) => { eprint f"onefile: {e.message}"; return 1 }
  }
}

exit start(args)?
