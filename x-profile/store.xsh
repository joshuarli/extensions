##! The archive database in a profile's folder, schema version 2.

use control
use model

## An open archive. Holding it locks the profile's folder.
export type Store = {db: SqliteDb, lock: FsLock, dir: Path, user: Str}
## Scan state as stored: posts, reason, operation, profile, cursors and completed_operations.
export type State = Map[Any]

const VERSION = "2"
const TABLES = [
  "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS posts (target_user_id TEXT NOT NULL, tweet_id TEXT NOT NULL, json TEXT NOT NULL, raw_tweet TEXT, PRIMARY KEY (target_user_id, tweet_id))",
  "CREATE TABLE IF NOT EXISTS state (target_user_id TEXT PRIMARY KEY, json TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS context_posts (target_user_id TEXT NOT NULL, tweet_id TEXT NOT NULL, json TEXT NOT NULL, raw_tweet TEXT, PRIMARY KEY (target_user_id, tweet_id))",
  "CREATE TABLE IF NOT EXISTS context_pages (target_user_id TEXT NOT NULL, focal_id TEXT NOT NULL, status TEXT NOT NULL, fetched_at TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (target_user_id, focal_id))",
  "CREATE TABLE IF NOT EXISTS search_windows (target_user_id TEXT NOT NULL, since TEXT NOT NULL, until TEXT NOT NULL, status TEXT NOT NULL, pages INTEGER NOT NULL, matches INTEGER NOT NULL, added INTEGER NOT NULL, fetched_at TEXT NOT NULL, PRIMARY KEY (target_user_id, since, until))",
]

proc columns(db: SqliteDb, table: Str) -> Result[List[Any], Error] {
  [row[1] for row in db.query(f"PRAGMA table_info({table})")?.rows]
}

proc migrate(db: SqliteDb) {
  for sql in TABLES { let _ = db.execute(sql)? }
  let present_columns = columns(db, "context_pages")?
  if "attempts" not in present_columns {
    let _ = db.execute("ALTER TABLE context_pages ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0")?
    let _ = db.execute("UPDATE context_pages SET attempts = 2 WHERE status = 'failed'")?
  }
  if "completion_valid" not in present_columns {
    let _ = db.execute("ALTER TABLE context_pages ADD COLUMN completion_valid INTEGER NOT NULL DEFAULT 0 CHECK (completion_valid IN (0, 1))")?
  }
  let found = db.query("SELECT value FROM meta WHERE key = 'schema_version'")?.rows
  if ! found.is_empty() {
    let version = found[0][0].require(Str)?
    fail f"Unsupported archive.db schema version: {version}" if version not in ["1", VERSION]
    if version == "1" {
      for table in ["posts", "context_posts"] {
        if "raw_tweet" not in columns(db, table)? { let _ = db.execute(f"ALTER TABLE {table} ADD COLUMN raw_tweet TEXT")? }
      }
    }
  }
  let _ = db.execute("INSERT INTO meta VALUES ('schema_version', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [VERSION])?
  Ok(())
}

proc commit(db: SqliteDb, outcome: Result[Any, Error]) -> Result[Any, Error] {
  match outcome {
    Ok(value) => {
      db.commit()
      value
    }
    Err(e) => {
      db.rollback()
      Err(e)
    }
  }
}

## Lock and open a profile's folder. Without a user id, take the newest scan already in it.
export proc open(dir: Path, user: Str? = null) -> Result[Store, Error] {
  fail f"There is no archive in {dir}." if user == null and !(dir / "archive.db").exists()
  dir.mkdir()
  let taken = fs.lock(dir, nonblocking: true)
  if let Err(e) = taken { return Err(RunBusy.Busy(f"Another run is using {dir}.")) when e is WouldBlock }
  let lock = taken?
  for entry in fs.children(dir)? {
    if entry.kind == "file" and entry.name.starts_with(".") and entry.name.ends_with(".tmp") { entry.path.remove() }
  }
  let db = sqlite.open(dir / "archive.db", busy_timeout: 5s)?
  db.begin(.Immediate)
  let _ = commit(db, migrate(db))?
  if user != null {
    db.begin(.Immediate)
    match commit(db, repack_raw(db, user)) {
      Ok(changed) => if changed.require(Bool)? { let _ = db.execute("VACUUM")? }
      Err(e) => return Err(e)
    }
  }
  return Store(db:, lock:, dir:, user:) when user != null
  let found = db.query("SELECT target_user_id FROM state ORDER BY json_extract(json, '$.updated_at') DESC LIMIT 1")?.rows
  let users = if ! found.is_empty() { found } else { db.query("SELECT target_user_id FROM posts LIMIT 1")?.rows }
  fail f"The archive in {dir} is empty." if users.is_empty()
  Store(db:, lock:, dir:, user: users[0][0].require()?)
}

proc repack_raw(db: SqliteDb, user: Str) -> Result[Bool, Error] {
  var changed = false
  for table in ["posts", "context_posts"] {
    var last = 0
    while true {
      let rows = db.query(f"SELECT rowid, raw_tweet FROM {table} WHERE target_user_id = ? AND raw_tweet IS NOT NULL AND raw_tweet NOT LIKE 'gz:%' AND rowid > ? ORDER BY rowid LIMIT 200", [user, last])?.rows
      break when rows.is_empty()
      for row in rows {
        let packed = model.pack_raw(row[1].require(Str)?)?
        if packed != null { let _ = db.execute(f"UPDATE {table} SET raw_tweet = ? WHERE rowid = ?", [packed, row[0].require(Int)?])?; changed = true }
        last = row[0].require(Int)?
      }
    }
  }
  changed
}

## Raised when another run holds the profile's folder.
export error RunBusy = Busy

## The stored scan state, or an empty one.
export proc state(store: Store) -> Result[State, Error] {
  let found = store.db.query("SELECT json FROM state WHERE target_user_id = ?", [store.user])?.rows
  return {} when found.is_empty()
  json.decode(found[0][0].require()?)?.require()?
}

## Replace the scan state.
export proc save_state(store: Store, value: State) -> Result[Unit, Error] {
  let _ = store.db.execute("INSERT INTO state VALUES (?, ?) ON CONFLICT (target_user_id) DO UPDATE SET json = excluded.json", [store.user, json.encode(value)?])?
  Ok(())
}

## Remember which account the browser is signed in as.
export proc save_viewer(store: Store, viewer: Str) -> Result[Unit, Error] {
  let _ = store.db.execute("INSERT INTO meta VALUES ('viewer_user_id', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [viewer])?
  Ok(())
}

## The account the archive was last collected with.
export proc viewer(store: Store) -> Result[Str?, Error] {
  let found = store.db.query("SELECT value FROM meta WHERE key = 'viewer_user_id'")?.rows
  if found.is_empty() { null } else { found[0][0].require(Str)? }
}

## How many of these posts are archived.
export proc known(store: Store, rows: List[model.Saved]) -> Result[Int, Error] {
  return 0 if rows.is_empty()
  let ids = [row.id for row in rows] |> unique-by .
  let sql = "SELECT COUNT(*) FROM posts WHERE target_user_id = ? AND tweet_id IN (SELECT value FROM json_each(?))"
  let found = store.db.query(sql, [store.user, json.encode(ids)?])?.rows[0][0].require(Int)?
  found + rows.len() - ids.len()
}

proc put(store: Store, table: Str, rows: List[model.Saved], replace: Bool) -> Result[Int, Error] {
  var added = 0
  for row in rows {
    let found = store.db.query(f"SELECT json, raw_tweet FROM {table} WHERE target_user_id = ? AND tweet_id = ?", [store.user, row.id])?.rows
    continue if ! found.is_empty() and !replace
    var old: model.Saved? = null
    if ! found.is_empty() {
      let post = json.decode(found[0][0].require()?)?.require(Map[Any])?
      old = model.Saved(id: row.id, post:, raw: model.unpack_raw(found[0][1].require(Str?)?)?)
    } else { added += 1 }
    let merged = model.merge(old, row)
    let _ = store.db.execute(
      f"INSERT INTO {table} VALUES (?, ?, ?, NULLIF(?, '')) ON CONFLICT (target_user_id, tweet_id) DO UPDATE SET json = excluded.json, raw_tweet = excluded.raw_tweet",
      [store.user, row.id, json.encode(merged.post)?, model.pack_raw(merged.raw)? ?? ""],
    )?
  }
  added
}

# Threads show other people's posts as text only.
pure context(row: model.Saved) -> model.Saved {
  var post = row.post
  post["media"] = []
  post["quoted_tweet"] = null
  post["card"] = null
  post["sort_index"] = row.id
  var by: Map[Any] = post["author"].require(Map[Any]) ?? {}
  by["profile_image_url"] = null
  post["author"] = by
  model.Saved(id: row.id, post:, raw: row.raw)
}

proc put_page(store: Store, own: List[model.Saved], embedded: List[model.Saved], strangers: List[model.Saved], next: State?) -> Result[Int, Error] {
  let added = put(store, "posts", own, true)? + put(store, "posts", embedded, false)?
  let _ = put(store, "context_posts", [context(row) for row in strangers if json.get(row.post, ["status"], "") == "available"], true)?
  if next != null { save_state(store, next) }
  added
}

## Save one page, and the state that follows it, in one transaction. Returns how many posts are new.
export proc save_page(store: Store, own: List[model.Saved], strangers: List[model.Saved], at: Str, next: State? = null) -> Result[Int, Error] {
  let embedded = model.nested(own, store.user, at)?
  store.db.begin(.Immediate)
  commit(store.db, put_page(store, own, embedded, strangers, next))?.require()?
}

## Rows in the posts or context_posts table.
export proc count(store: Store, table: Str) -> Result[Int, Error] {
  store.db.query(f"SELECT COUNT(*) FROM {table} WHERE target_user_id = ?", [store.user])?.rows[0][0].require()?
}

const MISSING = """
  WITH parents AS (
    SELECT json_extract(json, '$.in_reply_to_tweet_id') AS id, json_extract(json, '$.in_reply_to_user_id') = ?1 AS own
    FROM (SELECT json FROM posts WHERE target_user_id = ?1 UNION ALL SELECT json FROM context_posts WHERE target_user_id = ?1)
  )
  SELECT id, MAX(own) AS own, COALESCE((SELECT status FROM context_pages WHERE target_user_id = ?1 AND focal_id = id AND (status <> 'ok' OR completion_valid = 1)), 'new') AS status,
    COALESCE((SELECT attempts FROM context_pages WHERE target_user_id = ?1 AND focal_id = id), 0) AS attempts
  FROM parents
  WHERE id IS NOT NULL
    AND id NOT IN (SELECT tweet_id FROM posts WHERE target_user_id = ?1)
    AND id NOT IN (SELECT tweet_id FROM context_posts WHERE target_user_id = ?1)
  GROUP BY id"""

## Posts that archived replies answer but the archive lacks, this account's own first.
export proc missing(store: Store, limit: Int, attempts: Int) -> Result[List[Str], Error] {
  let sql = f"SELECT id FROM ({MISSING}) WHERE status IN ('new', 'failed') AND attempts < ?2 ORDER BY attempts, own DESC, LENGTH(id) DESC, id DESC LIMIT ?3"
  [row[0].require(Str)? for row in store.db.query(sql, [store.user, attempts, limit])?.rows]
}

## Whether the archive holds a post, as the account's own or as context.
export proc present(store: Store, id: Str) -> Result[Bool, Error] {
  ! store.db.query("SELECT 1 FROM posts WHERE target_user_id = ?1 AND tweet_id = ?2 UNION ALL SELECT 1 FROM context_posts WHERE target_user_id = ?1 AND tweet_id = ?2", [store.user, id])?.rows.is_empty()
}

## How many missing posts are in each state: new, failed, ok or unavailable.
export proc gaps(store: Store) -> Result[Map[Int], Error] {
  var out: Map[Int] = {
    [row[0].require(Str)?]: row[1].require(Int)?
    for row in store.db.query(f"SELECT status, COUNT(*) FROM ({MISSING}) GROUP BY status", [store.user])?.rows
  }
  out
}

## Record the outcome of asking X for one missing post.
export proc mark(store: Store, id: Str, status: Str) -> Result[Unit, Error] {
  let failed = status == "failed"
  let _ = store.db.execute(
    "INSERT INTO context_pages (target_user_id, focal_id, status, fetched_at, attempts, completion_valid) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (target_user_id, focal_id) DO UPDATE SET status = excluded.status, fetched_at = excluded.fetched_at, attempts = CASE excluded.status WHEN 'failed' THEN context_pages.attempts + 1 ELSE 0 END, completion_valid = excluded.completion_valid",
    [store.user, id, status, control.now()?, if failed { 1 } else { 0 }, if failed { 0 } else { 1 }],
  )?
  Ok(())
}

## Whether X already listed every search result of this period.
export proc searched(store: Store, since: Str, until_: Str) -> Result[Bool, Error] {
  ! store.db.query("SELECT 1 FROM search_windows WHERE target_user_id = ? AND since <= ? AND until >= ? AND status = 'ended'", [store.user, since, until_])?.rows.is_empty()
}

## How many archived posts were written in a year.
export proc saved_in(store: Store, year: Str) -> Result[Int, Error] {
  store.db.query("SELECT COUNT(*) FROM posts WHERE target_user_id = ? AND json_extract(json, '$.created_at') LIKE '% ' || ?", [store.user, year])?.rows[0][0].require()?
}

## Record what a search of one period returned, in place of unfinished searches inside it.
export proc save_window(store: Store, since: Str, until_: Str, status: Str, pages: Int, matches: Int, added: Int) -> Result[Unit, Error] {
  let _ = store.db.execute("DELETE FROM search_windows WHERE target_user_id = ?1 AND since >= ?2 AND until <= ?3 AND status <> 'ended' AND NOT (since = ?2 AND until = ?3)", [store.user, since, until_])?
  let _ = store.db.execute(
    "INSERT INTO search_windows VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (target_user_id, since, until) DO UPDATE SET status = excluded.status, pages = excluded.pages, matches = MAX(matches, excluded.matches), added = added + excluded.added, fetched_at = excluded.fetched_at",
    [store.user, since, until_, status, pages, matches, added, control.now()?],
  )?
  Ok(())
}

## Totals over the searched periods, or null before the first search.
export proc windows(store: Store) -> Result[Map[Any]?, Error] {
  let found = sqlite.rows(store.db, "SELECT COUNT(*) AS periods, SUM(status = 'ended') AS ended, MIN(since) AS since, MAX(until) AS until, SUM(matches) AS matches, SUM(added) AS added FROM search_windows WHERE target_user_id = ?", [store.user])?
  if found[0]["periods"] == 0 { null } else { found[0] }
}
