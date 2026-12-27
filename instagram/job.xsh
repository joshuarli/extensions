##! Parked job marker for failures that need deliberate resumption.

use control
use failures
use fsutil

## A parked job written to job.json.
export type ParkedJob = {reason: Str, message: Str, operation: Str, collection: Str, last_completed: Str?, parked_at: Str}

## The job marker path in the archive root.
export pure job_path(root: Path) -> Path { root / "job.json" }

## Read and validate a parked job, or null when none is parked.
export proc read_job(root: Path) -> Result[ParkedJob?, Error] {
  let raw = fsutil.read_text_or_null(job_path(root))?
  if raw == null { return null }
  let path = job_path(root)
  let decoded = json.decode(raw)
  if decoded is Err(_) { fail f"The parked job at {path} is unreadable." }
  let value = decoded ?? null
  let map_result = value.require(Map[Any])
  if map_result is Err(_) { fail f"The parked job at {path} is unreadable." }
  let record = map_result?
  let reason = match json.get(record, ["reason"], null).require(Str) {
    Ok(found) => found
    Err(_) => { fail f"The parked job at {path} is unreadable." }
  }
  let message = match json.get(record, ["message"], null).require(Str) {
    Ok(found) => found
    Err(_) => { fail f"The parked job at {path} is unreadable." }
  }
  let collection = match json.get(record, ["collection"], null).require(Str) {
    Ok(found) => found
    Err(_) => { fail f"The parked job at {path} is unreadable." }
  }
  let parked_at = match json.get(record, ["parkedAt"], null).require(Str) {
    Ok(found) => found
    Err(_) => { fail f"The parked job at {path} is unreadable." }
  }
  let operation = match json.get(record, ["operation"], null).require(Str) {
    Ok(found) => found
    Err(_) => ""
  }
  let last = match json.get(record, ["lastCompleted"], null).require(Str) {
    Ok(found) => found
    Err(_) => null
  }
  ParkedJob(reason:, message:, operation:, collection:, last_completed: last, parked_at:)
}

## Write job.json atomically with its fields in reference order.
export proc park_job(root: Path, reason: Str, message: Str, operation: Str, collection: Str, last_completed: Str?, parked_at: Str) -> Result[Unit, Error] {
  let lines = [
    "{",
    f"  \"reason\": {fsutil.json_string(reason)},",
    f"  \"message\": {fsutil.json_string(message)},",
    f"  \"operation\": {fsutil.json_string(operation)},",
    f"  \"collection\": {fsutil.json_string(collection)},",
    f"  \"lastCompleted\": {if last_completed == null { "null" } else { fsutil.json_string(last_completed) }},",
    f"  \"parkedAt\": {fsutil.json_string(parked_at)}",
    "}",
  ]
  fsutil.write_atomic_text(job_path(root), lines.join("\n") + "\n")
}

## Remove the parked job marker.
export proc clear_job(root: Path) -> Result[Unit, Error] {
  fsutil.remove_if_exists(job_path(root))
}

## Refuse work while a job is parked unless resume was explicitly requested.
export proc assert_runnable(root: Path, resume: Bool) -> Result[Unit, Error] {
  let job = read_job(root)?
  if job == null { return Ok(()) }
  let found = job?
  if resume { return Ok(()) }
  fail f"Instagram job parked at {found.parked_at} because {found.message} No work was started. Pass --resume after resolving it deliberately."
}

## Park the job for a typed failure that is not an interrupt or media skip.
export proc park_typed(root: Path, error: Error, collection: Str, last_completed: Str?) -> Result[Bool, Error] {
  let parked_at = control.now()?
  match error {
    failures.Failure.Auth {message, operation, ..} => {
      park_job(root, "auth", message, operation, collection, last_completed, parked_at)?
      return true
    }
    failures.Failure.AccountMismatch {message, ..} => {
      park_job(root, "auth", message, "session", collection, last_completed, parked_at)?
      return true
    }
    failures.Failure.RateLimit {message, operation, ..} => {
      park_job(root, "rate_limit", message, operation, collection, last_completed, parked_at)?
      return true
    }
    failures.Failure.Checkpoint {message, operation, ..} => {
      park_job(root, "checkpoint", message, operation, collection, last_completed, parked_at)?
      return true
    }
    failures.Failure.Warning {message, operation, ..} => {
      park_job(root, "warning", message, operation, collection, last_completed, parked_at)?
      return true
    }
    failures.Failure.Unrecognized {message, operation, ..} => {
      park_job(root, "unrecognized", message, operation, collection, last_completed, parked_at)?
      return true
    }
    failures.Failure.Transport {message, operation, ..} => {
      park_job(root, "transport", message, operation, collection, last_completed, parked_at)?
      return true
    }
    failures.Failure.Shape {message, operation, ..} => {
      park_job(root, "shape", message, operation, collection, last_completed, parked_at)?
      return true
    }
    failures.Failure.Stopped {..} => false
    else => false
  }
}
