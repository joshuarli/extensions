##! Discovery schema shared by the collection host and offline commands.

const SHARED = [
  "CREATE TABLE IF NOT EXISTS runs (run_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, feed TEXT NOT NULL, started_at TEXT NOT NULL, ended_at TEXT, stop_reason TEXT, budget_pages INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS posts (tweet_id TEXT NOT NULL, hash TEXT NOT NULL, json TEXT NOT NULL, observed_at TEXT NOT NULL, PRIMARY KEY(tweet_id,hash))",
  "CREATE TABLE IF NOT EXISTS derivations (input_hash TEXT NOT NULL, version TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(input_hash,version))",
]
const OBSERVATIONS = "CREATE TABLE IF NOT EXISTS observations (run_id TEXT NOT NULL, page INTEGER NOT NULL, entry_id TEXT NOT NULL, position INTEGER NOT NULL, tweet_id TEXT, author_id TEXT, author_handle TEXT, relationship TEXT NOT NULL, observed_at TEXT NOT NULL, PRIMARY KEY(run_id,page,entry_id))"
const PAGES = "CREATE TABLE IF NOT EXISTS raw_pages (run_id TEXT NOT NULL, page INTEGER NOT NULL, json BLOB NOT NULL, PRIMARY KEY(run_id,page))"
const COLLECTION = [
  OBSERVATIONS,
  PAGES,
  "CREATE TABLE IF NOT EXISTS checkpoints (run_id TEXT PRIMARY KEY, cursor TEXT)",
  "CREATE TABLE IF NOT EXISTS page_accounting (run_id TEXT NOT NULL, page INTEGER NOT NULL, json TEXT NOT NULL, PRIMARY KEY(run_id,page))",
  "CREATE TABLE IF NOT EXISTS page_failures (run_id TEXT NOT NULL, page INTEGER NOT NULL, detail TEXT NOT NULL, json BLOB NOT NULL, PRIMARY KEY(run_id,page))",
  "CREATE TABLE IF NOT EXISTS job_locks (account_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, acquired_at TEXT NOT NULL)",
]

## SQLite temporary and in-memory databases belong to the host connection.
export pure schema() -> Str { (SHARED + COLLECTION).join(";\n") + ";" }

## Offline reads need only the post, run and derivation tables.
export proc offline(db: SqliteDb) {
  for sql in SHARED { let _ = db.execute(sql)? }
}

proc legacy_observations(db: SqliteDb) -> Result[Bool, Error] {
  let columns = db.query("SELECT name FROM pragma_table_info('observations') WHERE name='page'")?.rows
  columns.is_empty()
}

proc observations(db: SqliteDb) {
  if legacy_observations(db)? {
    let _ = db.execute("ALTER TABLE observations RENAME TO observations_legacy")?
    let _ = db.execute(OBSERVATIONS)?
    let _ = db.execute("INSERT INTO observations SELECT run_id, 0, entry_id, position, tweet_id, author_id, author_handle, relationship, observed_at FROM observations_legacy")?
    let _ = db.execute("DROP TABLE observations_legacy")?
  }
}

# A single page can exceed the 16 MiB SQLite query limit. Slice bytes so a
# UTF-8 character split across chunks is preserved without decoding either half.
proc compressed(db: SqliteDb, id: Str, page: Int, size: Int) -> Result[Bytes, Error] {
  var offset = 0
  var chunks: List[Bytes] = []
  while offset < size {
    let row = db.query("SELECT substr(CAST(json AS BLOB), ?, 8388608) FROM raw_pages_legacy WHERE run_id=? AND page=?", [offset + 1, id, page])?.rows
    let chunk = row[0][0].require(Bytes)?
    if chunk.len() == 0 { fail "Incomplete legacy discovery page." }
    chunks += [chunk]
    offset += chunk.len()
  }
  compression.compress(bytes.concat(chunks), .Zlib)
}

proc legacy_pages(db: SqliteDb) -> Result[Bool, Error] {
  let current = db.query("SELECT name FROM pragma_table_info('raw_pages') WHERE name='json' AND upper(type)='BLOB'")?.rows
  current.is_empty()
}

proc pages(db: SqliteDb) {
  if !legacy_pages(db)? { return Ok(()) }
  let _ = db.execute("ALTER TABLE raw_pages RENAME TO raw_pages_legacy")?
  let _ = db.execute(PAGES)?
  let _ = db.execute("INSERT INTO raw_pages SELECT run_id,page,json FROM raw_pages_legacy WHERE typeof(json)='blob'")?
  let query = "SELECT run_id,page,length(CAST(json AS BLOB)) FROM raw_pages_legacy WHERE typeof(json)='text'"
  var batch = db.query(query + " ORDER BY run_id,page LIMIT 256")?.rows
  while !batch.is_empty() {
    for row in batch {
      let id = row[0].require(Str)?
      let page = row[1].require(Int)?
      let data = compressed(db, id, page, row[2].require(Int)?)?
      let _ = db.execute("INSERT INTO raw_pages VALUES(?,?,?)", [id, page, data])?
    }
    let last = batch[batch.len() - 1]
    batch = db.query(query + " AND (run_id,page) > (?,?) ORDER BY run_id,page LIMIT 256", [last[0], last[1]])?.rows
  }
  let counts = db.query("SELECT (SELECT count(*) FROM raw_pages), (SELECT count(*) FROM raw_pages_legacy)")?.rows[0]
  if counts[0] != counts[1] { fail "Incomplete legacy discovery page migration." }
  let _ = db.execute("DROP TABLE raw_pages_legacy")?
}

## Check both legacy layouts under the same writer lock as their replacement.
export proc initialize(path: Path) {
  path.parent().mkdir(parents: true)?
  with db = sqlite.open(path)? {
    let _ = db.query("PRAGMA journal_mode = WAL")?
    offline(db)
    for sql in COLLECTION { let _ = db.execute(sql)? }
    if !legacy_observations(db)? and !legacy_pages(db)? { return Ok(()) }
    db.begin(.Immediate)?
    observations(db)
    pages(db)
    db.commit()?
  }
}
