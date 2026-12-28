use arguments
use explode
use repack

proc start(argv: List[Str]) -> Int {
  if argv.is_empty() or "--help" in argv or "-h" in argv {
    let help = "onefile — save a web page as a self-extracting archive\n\nUsage:\n  dl onefile save <url> [options]\n  dl onefile explode <archive> [--out DIR]\n  dl onefile repack <archive> [--out DIR] [--portable]\n\nSave options:\n  --out DIR  output directory (ONEFILE_OUT; default $DL_ROOT/onefile)\n  --backend helium|bctl  browser backend (ONEFILE_BACKEND; default helium)\n  --session NAME  bctl session (ONEFILE_SESSION; default onefile)\n  --cdp-url URL  attach to CDP (ONEFILE_CDP_URL; default http://127.0.0.1:9222)\n  --portable  write one .portable.html that opens without a local server (about a third larger)\n  --help, -h  show help\n  --version, -v  show version\n\nExplode options:\n  --out DIR  directory for the exported folder (default: the archive's directory)\n\nRepack options:\n  --out DIR  output directory (default: the archive's directory)\n  --portable  write the inline single-file layout instead of the appended one\n\nExamples:\n  pnpm dl onefile save https://example.com/ --out ./saved\n  pnpm dl onefile save https://example.com/ --portable\n  pnpm dl onefile explode \"./saved/Example.u.zip.html\"\n  pnpm dl onefile repack \"./saved/Example.u.zip.html\" --portable"
    print $help
    return 0
  }
  if argv.len() == 1 and argv[0] in ["--version", "-v"] {
    print "onefile 0.1.0"
    return 0
  }
  if argv[0] == "save" {
    eprint "onefile: native save is not implemented"
    return 1
  }
  if argv[0] not in ["explode", "repack"] {
    eprint f"onefile: Unknown command: {argv[0]}\nTry onefile --help."
    return 2
  }
  let flags = if argv[0] == "repack" { ["portable"] } else { [] }
  let parsed = arguments.parse(argv[1..], ["out"], flags)
  if let Err(e) = parsed {
    eprint f"onefile: {e.message}\nTry onefile --help."
    return 2
  }
  let options = parsed?
  if options.positional.is_empty() {
    eprint f"onefile: Missing archive path for {argv[0]}\nTry onefile --help."
    return 2
  }
  let file = path.absolute(fp"{options.positional[0]}")?
  let out = path.absolute(fp"{options.values.get("out") ?? file.parent().display()}")?
  let written = if argv[0] == "explode" { explode.write(file, out) } else { repack.write(file, out, "portable" in options.flags) }
  match written {
    Ok(page) => { print (page.display()); return 0 }
    Err(e) => { eprint f"onefile: {e.message}"; return 1 }
  }
}

exit start(args)?
