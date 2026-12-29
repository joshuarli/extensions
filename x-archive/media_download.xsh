##! Coordinate the media publisher and its transfer workers through their line protocol.

use interruption
use media

## One publisher progress snapshot.
export type Progress = {total: Int, downloaded: Int, failed: Int, skipped: Int}
## One downloaded file outcome.
export type Downloaded = {filename: Str, bytes: Int, sha256: Str}
## One failed file outcome.
export type Failed = {filename: Str, error: Str, publication: Bool}
## One skipped file outcome.
export type Skipped = {filename: Str, bytes: Int}
## The outcome of one media batch.
export type Summary = {total: Int, downloaded: Int, failed: List[Failed], skipped: List[Skipped], downloadedDetails: List[Downloaded], stopped: Bool, progress: List[Progress], planned: Int}

type Plan = {slots: List[Int], total: Int}
type RawSummary = {total: Int, downloaded: Int, failed: List[Failed], skipped: List[Skipped], downloadedDetails: List[Downloaded]}
type Receipt = {slot: Int, next: Int?, progress: Progress}
type Worker = {handle: ProcessHandle, job: Int}

proc write_line(handle: ProcessHandle, text: Str) -> Result[Unit, Error] {
  let data = bytes.from_text(text + "\n")
  var sent = 0
  while sent < data.len() {
    match handle.write_stdin(data.slice(sent), timeout: 5s) {
      Ok(count) => sent += count
      Err(e) => fail f"The media process stopped: {e.message}"
    }
  }
  Ok(())
}

proc read_line(handle: ProcessHandle, signals: SqliteDb, limit_ms: Int) -> Result[Str?, Error] {
  let deadline = time.now() + limit_ms + 10000
  while true {
    if let _ = interruption.stopped(signals)? { fail "Stopped by user." }
    match handle.read_stdout_line(1048576, timeout: 250ms) {
      Ok(found) => {
        if found == null { fail "The media process closed." }
        return (found as Str).trim()
      }
      Err(ProcessError.Timeout {..}) => {
        if time.now() > deadline { fail "The media process did not answer." }
      }
      Err(e) => fail f"The media process failed: {e.message}"
    }
  }
}

proc read_final(handle: ProcessHandle) -> Result[Str?, Error] {
  match handle.read_stdout_line(1048576, timeout: 300s) {
    Ok(found) => {
      if found == null { fail "The media publisher closed." }
      (found as Str).trim()
    }
    Err(e) => fail f"The media publisher failed: {e.message}"
  }
}

proc poll_worker(handle: ProcessHandle) -> Result[Str?, Error] {
  match handle.read_stdout_line(1048576, timeout: 50ms) {
    Ok(found) => {
      if found == null { fail "The media worker closed." }
      (found as Str).trim()
    }
    Err(ProcessError.Timeout {..}) => null
    Err(e) => fail f"The media worker failed: {e.message}"
  }
}

proc worker_words(root: Path, override: List[Str]?) -> List[Str] {
  if let words = override { return words }
  [root.display() + "/xsh/run", (root / "x-profile/download.xsh").display()]
}

proc publisher_words(root: Path, override: List[Str]?) -> List[Str] {
  if let words = override { return words }
  [root.display() + "/xsh/run", (root / "x-profile/publish.xsh").display()]
}

proc launch(words: List[Str]) -> Result[ProcessHandle, Error] {
  process.spawn_duplex(process.command_argv(words[0], words), 48h)
}

proc send_job(worker: Worker, jobs: List[media.Job]) -> Result[Unit, Error] {
  write_line(worker.handle, json.encode(jobs[worker.job].url)?)
}

## Download every planned job into folder/media and return the batch summary.
export proc download(root: Path, folder: Path, jobs: List[media.Job], max_bytes: Int, signals: SqliteDb, publisher_override: List[Str]? = null, worker_override: List[Str]? = null) -> Result[Summary, Error] {
  let media_dir = folder / "media"
  media_dir.mkdir(parents: true)?
  let staging = media_dir / f".download-{process.current_pid()?}"
  staging.mkdir(parents: true)?
  let publisher = launch(publisher_words(root, publisher_override) + [staging.display(), "resume"])?
  write_line(publisher, json.encode([job.filename for job in jobs])?)?
  let plan_line = read_final(publisher)?
  let plan = json.decode(plan_line ?? "")?.require(Plan)?
  var workers: List[Worker] = []
  var pending: List[Int] = []
  for first in plan.slots {
    pending += [first]
    let words = worker_words(root, worker_override)
    let slot = workers.len()
    let handle = process.spawn_duplex(process.command_argv(words[0], words + [staging.display(), f"{slot}", f"{max_bytes}"]), 48h)?
    workers += [Worker(handle:, job: first)]
  }
  for worker in workers {
    send_job(worker, jobs)?
  }
  var progress: List[Progress] = []
  var stopped = false
  var active = workers.len()
  while active > 0 {
    if let _ = interruption.stopped(signals)? {
      stopped = true
      break
    }
    for slot in range(workers.len()) {
      if workers[slot].job < 0 { continue }
      let line = poll_worker(workers[slot].handle)?
      if let result = line {
        write_line(publisher, result)?
        if let _ = interruption.stopped(signals)? { stopped = true; break }
        let receipt_line = read_line(publisher, signals, 300000)?
        let receipt = json.decode(receipt_line ?? "")?.require(Receipt)?
        if receipt.slot != slot { fail "Unexpected media publication result." }
        progress += [receipt.progress]
        if let next = receipt.next {
          workers[slot] = Worker(handle: workers[slot].handle, job: next)
          send_job(workers[slot], jobs)?
        } else {
          workers[slot] = Worker(handle: workers[slot].handle, job: -1)
          let _ = workers[slot].handle.close_stdin()
          active -= 1
        }
      }
    }
    if active > 0 and progress.is_empty() { time.sleep(10ms) }
  }
  if stopped {
    for worker in workers { let _ = worker.handle.cancel() }
  }
  for worker in workers { let _ = worker.handle.close_stdin() }
  let _ = publisher.close_stdin()
  let summary_line = read_final(publisher)?
  let _ = publisher.cancel()
  let raw = json.decode(summary_line ?? "")?.require(RawSummary)?
  let finished = raw.downloaded + raw.failed.len() + raw.skipped.len()
  if raw.total != plan.total or raw.downloaded != raw.downloadedDetails.len() or finished > plan.total or (!stopped and finished != plan.total) {
    fail "Inconsistent media publication counts."
  }
  let _ = staging.remove_dir()
  Summary(total: raw.total, downloaded: raw.downloaded, failed: raw.failed, skipped: raw.skipped, downloadedDetails: raw.downloadedDetails, stopped:, progress:, planned: plan.total)
}
