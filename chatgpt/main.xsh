use arguments
use dedup
use interruption

let signals = interruption.open()?
defer interruption.finish(signals)
on SIGINT [fs, process, error] { interruption.stop(signals, "INT") }
on SIGTERM [fs, process, error] { interruption.stop(signals, "TERM") }

const USAGE = "dl chatgpt — download ChatGPT conversations to your machine\n\nUsage:\n  dl chatgpt download [options]\n  dl chatgpt dedup [--out DIR]\n\nExample:\n  dl chatgpt download --limit 10 --no-media\n\nDedup rebuilds the derived indexes from saved records offline; it does not\nmodify records.jsonl or connect to the browser.\n\nOptions:\n  --since ISO            only archive chats at or after this ISO-8601 timestamp\n  --until ISO            only archive chats at or before this ISO-8601 timestamp\n  --time-field FIELD     created or updated (default: updated)\n  --out DIR              downloads root (default: $DL_ROOT/chatgpt,\n                         or CHATGPT_ARCHIVE_DOWNLOADS)\n  --include-archived     include the Archived section as well as active chats\n  --no-media             do not download media referenced by conversations\n  --max-media-size SIZE  largest media file to save (default 16MB; 0 disables).\n                         SIZE is bytes or B/KB/MB/GB, e.g. 16MB or 500KB.\n                         Oversized media stays in the records but is not written.\n  --limit N              write at most N new records in this run\n  --backend NAME         helium (default) or bctl\n  --session NAME         bctl session to launch or attach to (default: chatgpt-archive,\n                         or CHATGPT_ARCHIVE_SESSION)\n  --cdp-url URL          attach to an existing CDP endpoint instead of launching\n                         Helium (http://127.0.0.1:9222) or a bctl session\n  --help, -h             show this help\n  --version, -v          print the version\n\nBrowser and sign-in:\n  The default backend attaches to Helium's debugging port on 127.0.0.1:9222.\n  Start Helium with remote debugging enabled and sign in to chatgpt.com once\n  in that browser. The run reuses an open https://chatgpt.com/* tab, or opens\n  one if needed. Use --cdp-url to attach to another endpoint, or\n  --backend bctl to use a dedicated session. ChatGPT traffic goes through\n  that page; no cookies or access tokens are written to disk.\n\nTimeframe:\n  --since and --until are inclusive ISO-8601 timestamps compared against the\n  field selected by --time-field (default: updated). A chat created before\n  --since is still archived when its update time falls inside the range.\n  The filter is applied to conversation metadata before full conversations\n  are fetched.\n\nResume:\n  Each account archives to DIR/chatgpt-<account-id>/: records.jsonl,\n  media/, state.json and manifest.json. The records file is append-only: a\n  rerun skips saved ids, appends missing ones and appends a new line for any\n  chat updated since it was saved. state.json checkpoints the conversation\n  lists, so a completed archive stops listing at the first page already\n  covered by saved records. Use --limit for a timeboxed run and rerun to\n  continue on any later day. manifest.json is rewritten at the end of every\n  run from what was saved, including a stopped run.\n\n  Press Ctrl-C once to stop after the current record or media file; saved\n  data is kept and re-running resumes. Press it again to force exit. The\n  interrupted run exits 130.\n\nMedia:\n  Referenced images, files and other media are downloaded into the account's\n  media/ folder and counted in manifest.json. Files already on disk are\n  skipped; oversized files stay referenced in records.jsonl and are listed\n  under media.oversized so a later run with a larger limit can fetch them.\n  Downloads are best-effort: a missing library file, an expired link or a\n  non-2xx body is reported as a failure without failing the archive. Use\n  --no-media to skip media entirely. No cookies, tokens or headers are\n  written to disk.\n"

proc output_dir(words: List[Str]) -> Result[Path, Error] {
  let parsed = arguments.parse(words, ["out"], [])?
  if !parsed.positional.is_empty() { fail f"Unexpected argument: {parsed.positional[0]}" }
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
  io.write_stdout(USAGE)
  exit 0
}
if args[0] in ["--version", "-v"] {
  print "chatgpt-archive-cli 0.1.0"
  exit 0
}
if args[0] != "dedup" {
  eprint f"Unknown command \"{args[0]}\".\n\n{USAGE}"
  exit 2
}
let root = output_dir(args[1..])
if let Err(e) = root { eprint (e.message); exit 2 }
match dedup.run_offline(root?) {
  Ok(code) => exit code
  Err(e) => { eprint f"chatgpt-archive dedup failed: {e.message}"; exit 1 }
}
