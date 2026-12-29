##! Collection store transactions through the collection.xsh actions.

## One observation run.
export type Run = {runId: Str, accountId: Str, feed: Str, startedAt: Str, endedAt: Str?, stopReason: Str?, budgetPages: Int}
## The latest prior run identity.
export type Prior = {accountId: Str, feed: Str}

proc invoke(root: Path, dir: Path, action: Str, input: Str) -> Result[Str, Error] {
  let runner = root / "xsh/run"
  let script = root / "x-discovery/collection.xsh"
  let call = process.command_argv(runner, [runner.display(), script.display(), dir.display(), action], stdin: bytes.from_text(input))
  let got = process.capture(call)?
  if !got.status.ok {
    let detail = got.stderr.decode_lossy().trim()
    fail if detail == "" { "Discovery storage failed: " + action } else { detail }
  }
  got.stdout.decode_lossy()
}

## The latest run in the store, if any.
export proc latest(root: Path, dir: Path) -> Result[Prior?, Error] {
  let text = invoke(root, dir, "latest", "")?
  if text.trim() == "" or text.trim() == "null" { return null }
  json.decode(text)?.require(Prior)
}

## Every saved post id in the store.
export proc post_ids(root: Path, dir: Path) -> Result[List[Str], Error] {
  let text = invoke(root, dir, "ids", "")?
  if text.trim() == "" { return [] }
  json.decode(text)?.require(List[Str])
}

## The saved checkpoint cursor for one run.
export proc checkpoint(root: Path, dir: Path, run_id: Str) -> Result[Str?, Error] {
  let text = invoke(root, dir, "cursor", json.encode(run_id)? + "\n")?
  if text.trim() == "" or text.trim() == "null" { return null }
  json.decode(text)?.require(Str)
}

## Try to take the job lock for one run.
export proc acquire(root: Path, dir: Path, account_id: Str, run_id: Str, at: Str) -> Result[Bool, Error] {
  let text = invoke(root, dir, "acquire", json.encode({accountId: account_id, runId: run_id, at})? + "\n")?
  json.decode(text)?.require(Bool)
}

## Refresh the job lock for one run.
export proc renew(root: Path, dir: Path, account_id: Str, run_id: Str, at: Str) -> Result[Unit, Error] {
  let _ = invoke(root, dir, "renew", json.encode({accountId: account_id, runId: run_id, at})? + "\n")?
  Ok(())
}

## Release the job lock for one run.
export proc release(root: Path, dir: Path, account_id: Str, run_id: Str) -> Result[Unit, Error] {
  let _ = invoke(root, dir, "release", json.encode({accountId: account_id, runId: run_id})? + "\n")?
  Ok(())
}

## Record the start of one run.
export proc begin(root: Path, dir: Path, observation: Run) -> Result[Unit, Error] {
  let _ = invoke(root, dir, "begin", json.encode(observation)? + "\n")?
  Ok(())
}

## Record how one run ended.
export proc finish(root: Path, dir: Path, run_id: Str, stop_reason: Str, at: Str) -> Result[Unit, Error] {
  let _ = invoke(root, dir, "finish", json.encode({runId: run_id, stopReason: stop_reason, at})? + "\n")?
  Ok(())
}

## Commit one decoded page and its raw body.
export proc commit_page(root: Path, dir: Path, run_id: Str, feed: Str, page: Int, data: Any, posts: List[Any], cursor: Str?, accounting: Any) -> Result[Unit, Error] {
  let body = json.encode(data)?
  var stamped: List[Str] = []
  for post in posts {
    var row = post.require(Map[Any])?
    row["feed"] = feed
    stamped += [json.encode(row)?]
  }
  let input = json.encode({runId: run_id, page: page, cursor: cursor, size: bytes.from_text(body).len(), accounting: json.encode(accounting)?, posts: stamped})? + "\n" + body
  let _ = invoke(root, dir, "page", input)?
  Ok(())
}

## Record one failed page and its raw body.
export proc save_failure(root: Path, dir: Path, run_id: Str, page: Int, data: Any, detail: Str) -> Result[Unit, Error] {
  let body = json.encode(data)?
  let input = json.encode({runId: run_id, page: page, size: bytes.from_text(body).len(), detail})? + "\n" + body
  let _ = invoke(root, dir, "failure", input)?
  Ok(())
}
