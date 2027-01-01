use browser
use download
use command as archive_command
use interruption
use listing
use shadowdriver

type Parsed = {kind: Str, message: Str?, since: Str?, until: Str?, sinceMs: Int?, untilMs: Int?}

let signals = interruption.open()?
defer interruption.finish(signals)
on SIGINT [fs, process, error, io] {
  interruption.stop(signals, "INT")
  if !args.is_empty() and args[0] == "download" {
    eprint "Stopping after the current record or media file. Saved data is kept; re-running resumes. Ctrl-C again to force exit."
    io.flush_stderr()
    Ok(())
  } else {
    Ok(())
  }
}
on SIGTERM [fs, process, error] { interruption.stop(signals, "TERM") }

if args.is_empty() or args[0] in ["", "--help", "-h"] or ((args[0] == "download" or archive_command.conversation_id(args[0]) != null) and ("--help" in args or "-h" in args)) {
  io.write_stdout(archive_command.usage(true)?)
  exit 0
}
if args[0] in ["--version", "-v"] {
  print "chatgpt-archive-cli 0.1.0"
  exit 0
}
let download_words = if args[0] == "download" { args[1..] } else if archive_command.conversation_id(args[0]) != null { args } else { null }
if let words = download_words {
  let raw = archive_command.download(words)
  if let Err(e) = raw { eprint (e.message); exit 2 }
  let parsed = json.decode(raw?)?.require(Parsed)?
  if let since = parsed.since {
    if parsed.sinceMs == null and listing.bound(since) == null {
      io.write_stderr(f"--since must be an ISO-8601 timestamp, got \"{since}\"." + "\n\n" + archive_command.usage(false)? + "\n")
      exit 2
    }
  }
  if let until_text = parsed.until {
    if parsed.untilMs == null and listing.bound(until_text) == null {
      io.write_stderr(f"--until must be an ISO-8601 timestamp, got \"{until_text}\"." + "\n\n" + archive_command.usage(false)? + "\n")
      exit 2
    }
  }
  if parsed.kind != "download" {
    io.write_stderr((parsed.message ?? "") + "\n\n" + archive_command.usage(false)? + "\n")
    exit 2
  }
  let options = json.decode(raw?)?.require(download.Options)?
  let resolved = shadowdriver.resolve("CHATGPT_ARCHIVE", "chatgpt-archive", options.backend, options.session, options.cdpUrl)
  if let Err(e) = resolved { eprint f"chatgpt-archive download failed: {e.message}"; exit 1 }
  let tab_result: Result[browser.Tab, Error] = match shadowdriver.executable("CHATGPT_ARCHIVE") {
    Ok(driver) => browser.open(driver, resolved?.endpoint ?? "")
    Err(e) => Err(e)
  }
  match tab_result {
    Ok(tab) => {
      defer browser.close(tab)
      let outcome_result = if options.target != null { download.execute_single(tab, options, signals) } else { download.execute(tab, options, signals) }
      match outcome_result {
        Ok(outcome) => {
          print (outcome.message)
          if outcome.stopped {
            interruption.clear(signals)
            exit 130
          }
          exit 0
        }
        Err(e) => {
          if let _ = interruption.stopped(signals)? {
            eprint "Interrupted. Saved data is kept; re-running resumes."
            interruption.clear(signals)
            exit 130
          }
          eprint f"chatgpt-archive download failed: {e.message}"
          exit 1
        }
      }
    }
    Err(e) => {
      if let _ = interruption.stopped(signals)? {
        eprint "Interrupted. Saved data is kept; re-running resumes."
        interruption.clear(signals)
        exit 130
      }
      eprint f"chatgpt-archive download failed: {e.message}"
      exit 1
    }
  }
}
eprint f"Unknown command \"{args[0]}\".\n\n{archive_command.usage(true)?}"
exit 2
