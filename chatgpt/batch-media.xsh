##! Assign up to four attachments and publish completed bodies one at a time.

use canonical
use media

const WORKERS = 4
type Job = {id: Str, filename: Str}
type Assignment = {index: Int, exists: Bool}
type Frame = {index: Int, length: Int?, error: Str?}
type Failure = {id: Str, error: Str, preview: Bool}

proc assign(dir: Path, index: Int, job: Job) -> Result[Assignment, Error] {
  guard media.valid_name(job.filename) else { fail "Invalid attachment name" }
  Assignment(index:, exists: (dir / job.filename).exists()?)
}

proc body(size: Int) -> Result[Bytes, Error] {
  var remaining = size
  var chunks: List[Bytes] = []
  while remaining > 0 {
    let chunk = io.stdin_read(if remaining > 65536 { 65536 } else { remaining })?
    guard chunk.len() > 0 else { fail "Incomplete attachment body" }
    chunks += [chunk]
    remaining -= chunk.len()
  }
  bytes.concat(chunks)
}

proc batch(dir: Path, limit: Int) -> Result[Unit, Error] {
  let jobs = json.decode(io.stdin_line()?)?.require(List[Job])?
  var cursor = if jobs.len() < WORKERS { jobs.len() } else { WORKERS }
  var pending = [assign(dir, i, jobs[i])? for i in range(cursor)]
  print (json.encode(pending)?)
  io.flush_stdout()
  var downloaded = 0
  var skipped = 0
  var errors: List[Failure] = []
  var oversized: List[Str] = []
  while true {
    let line = io.stdin_line()?
    if line == "" { break }
    let frame = json.decode(line)?.require(Frame)?
    let index = frame.index
    let matches = [task for task in pending if task.index == index]
    guard matches.len() == 1 else { fail "Unexpected attachment result" }
    guard matches[0].exists == (frame.length == null and frame.error == null) else { fail "Missing or unexpected attachment payload" }
    pending = [task for task in pending if task.index != index]
    let job = jobs[index]
    let id = job.id
    let target = dir / job.filename
    if let length = frame.length {
      guard length >= 0 and frame.error == null else { fail "Invalid attachment frame" }
      let data = body(media.body_size(length, limit))?
      match media.publish(dir, job.filename, data, limit, length:) {
        Ok(media.Saved) => downloaded += 1
        Ok(media.Existing) => skipped += 1
        Ok(media.Oversized) => { skipped += 1; oversized += [id] }
        Err(e) => {
          if target.exists()? { skipped += 1 } else {
            errors += [Failure(id:, error: e.message, preview: e is media.Attachment.Response)]
          }
        }
      }
    } else if frame.error == null or target.exists()? {
      skipped += 1
    } else {
      errors += [Failure(id:, error: frame.error, preview: false)]
    }
    var next: Assignment? = null
    if cursor < jobs.len() {
      let task = assign(dir, cursor, jobs[cursor])?
      next = task
      pending += [task]
      cursor += 1
    }
    let done = downloaded + skipped + errors.len()
    print (json.encode({index, done, next})?)
    io.flush_stdout()
  }
  let failures = errors |> sort-by canonical.utf16_order(.id)
  let large = oversized |> sort-by canonical.utf16_order(.)
  print (json.encode({downloaded, skipped, failed: errors.len(), errors: failures, oversized: large})?)
  Ok(())
}

if args.len() != 2 { eprint "Usage: batch-media.xsh DIRECTORY LIMIT"; exit 2 }
if let Err(e) = batch(fp"{args[0]}", args[1].parse_int()?) {
  eprint (e.message)
  exit 1
}
