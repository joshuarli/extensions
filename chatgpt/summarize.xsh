use history
use state

type Counts = {written: Int, refreshed: Int, skipped: Int}
type Run = {counts: Counts, prior: Str, active: history.Listing, archived: history.Listing, stopped: Bool, details: history.Details}

pure timeframe(details: history.Details) -> Str {
  let field = if details.timeField == history.Created { "created" } else { "updated" }
  if details.since == null and details.until == null { return f"{field}: any time" }
  let start = details.since ?? "beginning"
  let end = details.until ?? "now"
  f"{field}: {start} .. {end}"
}

pure media_note(media: history.Media) -> Str {
  var text = f"Media: {media.downloaded} downloaded, {media.failed} failed, {media.skipped} skipped."
  if !media.errors.is_empty() {
    let shown = if media.errors.len() > 2 { media.errors[..2] } else { media.errors }
    let examples = [f"{item.id} ({item.error})" for item in shown]
    text += " Failed media: " + examples.join("; ")
    if media.errors.len() > 2 { text += f" and {media.errors.len() - 2} more" }
    text += ". See manifest.json for all failures."
  }
  if !media.oversized.is_empty() { text += " Oversized media: " + media.oversized.join(", ") + "." }
  text
}

pure report(job: Run, saved: history.Summary, output: Str) -> Result[Str, Error] {
  let counts = job.counts
  let media = job.details.media
  let window = timeframe(job.details)
  let undecodable = saved.index.undecodable
  var progress = f"archived {counts.written}, refreshed {counts.refreshed}, skipped {counts.skipped}, media {media.downloaded}/{media.failed}/{media.skipped}, output {output}"
  var message = f"Archived {counts.written} conversation(s), refreshed {counts.refreshed}, skipped {counts.skipped} already saved. "
  message += media_note(media) + f" Timeframe: {window}. Output: {output}"
  if undecodable > 0 {
    progress += f", {undecodable} undecodable record line(s) kept"
    message += f" {undecodable} undecodable record line(s) kept in records.jsonl."
  }
  if job.stopped {
    progress += ", stopped"
    message += " Stopped early; rerun to resume."
  }
  json.encode({total: saved.index.by_id.len(), archived: saved.archived, undecodable, timeframe: window, progress, message})
}

if args.len() != 2 { eprint "Usage: summarize.xsh DIRECTORY ACCOUNT"; exit 2 }
let input = json.decode(io.stdin_text()?)?.require(Run)?
guard let prior = state.decode(input.prior) else { eprint "Invalid archive checkpoint."; exit 1 }
if prior.account_id != args[1] { eprint "The archive account changed."; exit 1 }
if input.active.pages < 0 or input.archived.pages < 0 { eprint "Invalid listing page count."; exit 1 }
if input.counts.refreshed < 0 or input.counts.refreshed > input.counts.written or input.counts.skipped < 0 {
  eprint "Invalid conversation counts."
  exit 1
}
let dir = fp"{args[0]}"
let summary = history.summarize(dir, prior, input.active, input.archived, input.stopped)?
let response = report(input, summary, args[0])?
history.publish_manifest(dir, summary, input.details)?
print $response
io.flush_stdout()
state.write(dir / "state.json", summary.next)?
