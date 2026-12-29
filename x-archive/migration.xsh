##! Open the local collection schema and import flat archives before their first use.

use bookmark
use store

## Each collection has its own database. Only bookmarks have a folders file.
export enum Kind: Str { Bookmarks = "bookmarks", Likes = "likes" }

const TABLES = [
  "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS posts (tweet_id TEXT PRIMARY KEY, json TEXT NOT NULL, raw_tweet TEXT, inserted INTEGER NOT NULL DEFAULT 0)",
  "CREATE TABLE IF NOT EXISTS folders (id TEXT PRIMARY KEY, name TEXT NOT NULL, inserted INTEGER NOT NULL DEFAULT 0)",
  "CREATE TABLE IF NOT EXISTS scan_state (key TEXT PRIMARY KEY, json TEXT NOT NULL)",
]

proc present(file: Path) -> Result[Bool, Error] {
  if !file.exists(follow_symlinks: false)? { return false }
  guard file.is_file()? else { fail f"Expected a regular archive file at {file}" }
  true
}

proc rows(file: Path) -> Result[List[Any], Error] {
  let error = f"Cannot parse archive {file}"
  guard let text = file.read_text() else { fail error }
  let content = if text.starts_with("\u{feff}") { text[1..] } else { text }
  guard let data = json.decode(content) else { fail error }
  guard let records = data.require(List[Any]) else { fail f"Archive {file} must contain a JSON array" }
  records
}

proc import_posts(db: SqliteDb, path: Path) {
  for index, value in rows(path)? {
    let post = bookmark.restore(store.Post(json: json.encode(value)?, raw_tweet: null))?
    let _ = db.execute("""
      INSERT INTO posts (tweet_id, json, raw_tweet, inserted) VALUES (?, ?, ?, ?)
      ON CONFLICT(tweet_id) DO UPDATE SET json = excluded.json, raw_tweet = excluded.raw_tweet
    """, [post.id, json.encode(post.post)?, post.raw, index])?
  }
}

proc import_folders(db: SqliteDb, path: Path) {
  var index = 0
  for value in rows(path)? {
    if let Ok(folder) = value.require(store.Folder) {
      let _ = db.execute("""
        INSERT INTO folders (id, name, inserted) VALUES (?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name
      """, [folder.id, folder.name, index])?
      index += 1
    }
  }
}

## Commit the schema marker and all imported rows together. Renames happen only
## after commit so reopening can safely replay files left by an interruption.
export proc initialize(dir: Path, kind: Kind) -> Result[Unit, Error] {
  let name = if kind == Bookmarks { "bookmarks" } else { "likes" }
  let path = dir / f"{name}.db"
  let posts = dir / f"{name}.json"
  let folders = dir / "folders.json"
  dir.mkdir(parents: true)?
  let _ = present(path)?
  with db = sqlite.open(path, busy_timeout: 5s)? {
    let _ = db.query("PRAGMA journal_mode = WAL")?
    for statement in TABLES { let _ = db.execute(statement)? }
    db.begin(.Immediate)?
    let version = db.query("SELECT value FROM meta WHERE key = 'schema_version'")?.rows
    if !version.is_empty() {
      let actual = version[0][0].require(Str)?
      guard actual == "1" else { fail f"Unsupported {name} archive schema version: {actual}" }
    }
    for table in ["posts", "folders"] {
      let column = db.query("SELECT name FROM pragma_table_info(?) WHERE name = 'inserted'", [table])?.rows
      if column.is_empty() { let _ = db.execute(f"ALTER TABLE {table} ADD COLUMN inserted INTEGER NOT NULL DEFAULT 0")? }
    }
    let items = present(posts)?
    let labels = kind == Bookmarks and present(folders)?
    if items { import_posts(db, posts)? }
    if labels { import_folders(db, folders)? }
    if items or labels { let _ = db.execute("INSERT OR REPLACE INTO meta VALUES ('legacy_migrated', '1')")? }
    if version.is_empty() { let _ = db.execute("INSERT INTO meta VALUES ('schema_version', '1')")? }
    db.commit()?
    if items { posts.rename(to: fp"{posts}.migrated", overwrite: true)? }
    if labels { folders.rename(to: fp"{folders}.migrated", overwrite: true)? }
    Ok(())
  }
}
