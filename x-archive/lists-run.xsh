##! Download following and follower lists through a native browser tab.

use browser
use interruption
use paths
use progress
use shadowdriver
use social
use status
use summary

type Options = {kind: Str, batches: List[Any], profileOptions: List[Str], action: Str, render: Bool, maxMediaBytes: Int, out: Str?, backend: Str?, session: Str?, cdpUrl: Str?}

let signals = interruption.open()?
defer interruption.finish(signals)
on SIGINT [fs, process, error] { interruption.stop(signals, "INT") }
on SIGTERM [fs, process, error] { interruption.stop(signals, "TERM") }

let folder = process.script_path()?.resolve()?.parent()
let root = folder.parent()
let options = json.decode(args[0])?.require(Options)?
let resolved = shadowdriver.resolve("X_ARCHIVE", "xarchive", options.backend, options.session, options.cdpUrl)
if let Err(e) = resolved { eprint f"x lists failed: {e.message}"; exit 1 }
let hint = if resolved?.session != null {
  let session = resolved?.session ?? "xarchive"
  f"Not signed in to X in the bctl session \"{session}\". Run `bctl profile login {session}` once, then retry."
} else {
  "Not signed in to X in this Helium (no twid cookie). Sign in to x.com first."
}
let tab_result: Result[browser.Tab, Error] = match shadowdriver.executable("X_ARCHIVE") {
  Ok(driver) => browser.open(driver, resolved?.endpoint ?? "", "home", [], signals, hint)
  Err(e) => Err(e)
}
match tab_result {
  Ok(tab) => {
    let log = status.open()?
    match social.download(root, tab, paths.downloads_root(options.out)?, null, log, progress.create(), true) {
      Ok(found) => {
        let _ = browser.close(tab)
        let file = e"X_ARCHIVE_SUMMARY_FILE" ?? ""
        if file != "" {
          fp"{file}".write(json.encode(found.summary)?)
        } else {
          print (summary.lists_line(found.summary.folder, found.summary.following, found.summary.followers, found.summary.reason))
        }
        exit 0
      }
      Err(e) => {
        let _ = browser.close(tab)
        if let _ = interruption.stopped(signals)? {
          eprint "Interrupted. Saved lists are kept; re-running resumes."
          interruption.reraise(interruption.stopped(signals)? ?? "INT")
        }
        eprint f"x lists failed: {e.message}"
        exit 1
      }
    }
  }
  Err(e) => {
    if let _ = interruption.stopped(signals)? {
      eprint "Interrupted. Saved lists are kept; re-running resumes."
      interruption.reraise(interruption.stopped(signals)? ?? "INT")
    }
    eprint f"x lists failed: {e.message}"
    exit 1
  }
}
