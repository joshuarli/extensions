##! Serialize local find and follow-state updates through the same persistent SQLite lock.

use records

enum FindStatus: Str { Seen = "seen", Followed = "followed" }
type Find = {tweet_id: Str, author_id: Str, author_handle: Str, source_url: Str, topic_score: Union[Int, Float], links: List[Str], note: Str, discovered_at: Str, status: FindStatus, followed_at: Str?}
type Entry = {find: Find, line: Str}
## The SDK handles records outside the native JSON range and provides detailed parse errors.
export error Input = Unreadable
## Counts reported by the track command.
export type Summary = {added: Int, duplicates: Int, accounts: Int}

proc acquire(path: Path) -> Result[SqliteDb, Error] {
  let lock = fp"{path}.lock"
  let deadline = time.monotonic()? + 10000000000
  let timeout = f"Timed out waiting for the ledger lock at {lock}."
  path.parent().mkdir(parents: true)?
  while true {
    if !lock.exists(follow_symlinks: false)? {
      let temp = fs.temp_sibling(lock)?
      tempdir dir at temp {
        let empty = dir / "reservation"
        empty.write("", mode: 0o600)?
        let created = empty.hardlink(at: lock)
        if created is Err(_) and !lock.exists(follow_symlinks: false)? { fail f"Could not create ledger lock at {lock}." }
      }
    }
    let info = fs.stat(lock, follow_symlinks: false)?
    if info.kind == "file" and info.size == 0 { break }
    guard info.kind == "dir" else { fail f"Expected an empty ledger lock file at {lock}." }
    if time.now() - info.mtime_ns / 1000000 > 60000 {
      fail f"Legacy ledger lock directory at {lock} may still have a writer; stop all older writers before removing it."
    }
    if time.monotonic()? >= deadline { fail timeout }
    time.sleep(50ms)
  }
  let left = (deadline - time.monotonic()?) / 1000000
  guard left > 0 else { fail timeout }
  let db = sqlite.open(lock, mode: .ReadWrite, busy_timeout: time.millis(left))?
  # The lock file stays empty. Closing rolls back the reservation without unlinking it.
  if let Err(e) = db.begin(.Immediate) {
    db.close()
    if "Error code 5:" in e.message { fail timeout }
    return Err(e)
  }
  db
}

proc entries(file: Path) -> Result[List[Entry], Error] {
  if !file.exists()? { return [] }
  var number = 0
  var rows: List[Entry] = []
  for line in file.lines()? {
    number += 1
    continue when line.trim() == ""
    guard let parsed = json.decode(line) else {
      return Err(Input.Unreadable(f"Corrupt find record at line {number} of {file}"))
    }
    let invalid = Input.Unreadable(f"Invalid find record at line {number} of {file}")
    guard let item = parsed.require(Find) else { return Err(invalid) }
    if item.followed_at == null and json.get(parsed, ["followed_at"]) is Ok(_) { return Err(invalid) }
    rows += [Entry(find: item, line:)]
  }
  rows
}

## A ledger can contain several posts by the same author.
export proc followed(file: Path) -> Result[List[Str], Error] {
  var known: Map[Bool] = {}
  var ids: List[Str] = []
  for row in entries(file)? {
    let item = row.find
    if item.status == Followed and item.author_id not in known {
      known[item.author_id] = true
      ids += [item.author_id]
    }
  }
  ids
}

const ORDER = ["tweet_id", "author_id", "author_handle", "source_url", "topic_score", "links", "note", "discovered_at", "status", "followed_at"]

pure encode(item: Find, order: List[Str] = []) -> Result[Str, Error] {
  var record: Map[Any] = {tweet_id: item.tweet_id, author_id: item.author_id, author_handle: item.author_handle, source_url: item.source_url, topic_score: item.topic_score, links: item.links, note: item.note, discovered_at: item.discovered_at, status: item.status}
  if let at = item.followed_at { record["followed_at"] = at }
  json.encode(record, field_order: order)
}

## A null timestamp clears the local status. Do not refresh an existing follow timestamp.
export proc set_status(file: Path, author: Str, at: Str?) -> Result[Int, Error] {
  let lock = acquire(file)?
  defer { lock.close() }
  let rows = entries(file)?
  let status = if at == null { Seen } else { Followed }
  var changed = 0
  var lines: List[Str] = []
  for row in rows {
    var item = row.find
    if item.author_id == author and item.status != status {
      item.status = status
      item.followed_at = at
      changed += 1
    }
    lines += [encode(item, ORDER)?]
  }
  if changed > 0 { records.publish(file, lines.join("\n") + "\n") }
  changed
}

proc append(file: Path, fresh: List[Find]) -> Result[Int, Error] {
  let lock = acquire(file)?
  defer { lock.close() }
  let existing = entries(file)?
  var known = {[row.find.tweet_id]: true for row in existing}
  var lines = [row.line for row in existing]
  let count = lines.len()
  for item in fresh {
    continue when item.tweet_id in known
    known[item.tweet_id] = true
    lines += [encode(item)?]
  }
  if lines.len() > count { records.publish(file, lines.join("\n") + "\n") }
  lines.len() - count
}

## Record relevant posts and posts with links once per tweet ID.
export proc track(out: Path, file: Path) -> Result[Summary, Error] {
  let topics = json.read(out / "topics.json")?.require(List[records.Judgment])?
  let links = json.read(out / "links.json")?.require(List[records.Resource])?
  var judgments: Map[records.Judgment] = {}
  for topic in topics {
    guard topic.score.require(Int) is Ok(_) or topic.score.require(Float) is Ok(_) else { fail "Invalid topic score" }
    judgments[topic.tweet_id] = topic
  }
  var urls: Map[List[Str]] = {}
  for link in links {
    let id = link.source_tweet_id
    urls[id] = (urls.get(id) ?? []) + [link.url]
  }
  let now = time.now()
  let fraction = f"{1000 + now % 1000}"[1..]
  let at = time.format_ms(now, "%Y-%m-%dT%H:%M:%S", utc: true)? + f".{fraction}Z"
  var accounts: Map[Bool] = {}
  let entries: List[Find] = collect {
    for post in records.posts(out)? {
      let links = urls.get(post.tweet_id) ?? []
      let judgment = judgments.get(post.tweet_id) ?? null
      continue when links.is_empty() and (judgment == null or judgment.verdict != records.Relevant)
      accounts[post.author_handle] = true
      let note = records.clip(post.full_text, 300) + " — " + (if judgment == null { "resource link" } else { judgment.reason })
      let score: Union[Int, Float] = if judgment == null { 0 } else { judgment.score.require(Union[Int, Float])? }
      yield Find(tweet_id: post.tweet_id, author_id: post.author_id, author_handle: post.author_handle, source_url: records.source(post), topic_score: score, links:, note:, discovered_at: at, status: Seen, followed_at: null)
    }
  }
  let added = append(file, entries)?
  Summary(added:, duplicates: entries.len() - added, accounts: accounts.len())
}
