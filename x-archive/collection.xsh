##! Store local bookmark and like observations. Each invocation owns its connection.

use bookmark
use migration
use store

enum Action: Str { Init = "init", Seed = "seed", SavePage = "save-page", SaveFolders = "save-folders", SaveState = "save-state", Posts = "posts", Folders = "folders", State = "state" }
type Page = {items: List[Any], folder: Str?}

proc save_page(db: SqliteDb, page: Page) {
  var next = db.query("SELECT COALESCE(MAX(inserted), -1) + 1 FROM posts")?.rows[0][0].require(Int)?
  for value in page.items {
    let incoming = store.Post(json: json.encode(value)?, raw_tweet: null)
    let id = bookmark.decode(incoming)?.tweet_id
    let rows = db.query("SELECT json, raw_tweet FROM posts WHERE tweet_id = ?", [id])?.rows
    var previous: store.Post? = null
    if !rows.is_empty() { previous = store.Post(json: rows[0][0].require(Str)?, raw_tweet: rows[0][1].require(Str?)?) }
    let merged = bookmark.merge(previous, incoming, page.folder)?
    let _ = db.execute("""
      INSERT INTO posts (tweet_id, json, raw_tweet, inserted) VALUES (?, ?, ?, ?)
      ON CONFLICT(tweet_id) DO UPDATE SET json = excluded.json, raw_tweet = excluded.raw_tweet
    """, [id, merged.json, merged.raw_tweet, next])?
    if previous == null { next += 1 }
  }
}

proc save_folders(db: SqliteDb, folders: List[store.Folder]) {
  var next = db.query("SELECT COALESCE(MAX(inserted), -1) + 1 FROM folders")?.rows[0][0].require(Int)?
  for item in folders {
    let _ = db.execute("""
      INSERT INTO folders (id, name, inserted) VALUES (?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name
    """, [item.id, item.name, next])?
    next += 1
  }
}

proc posts(db: SqliteDb) {
  for ref in db.query("SELECT rowid FROM posts ORDER BY inserted, rowid")?.rows {
    let row = db.query("SELECT json, raw_tweet FROM posts WHERE rowid = ?", [ref[0].require(Int)?])?.rows[0]
    var fields = json.decode(row[0].require(Str)?)?.require(Map[Any])?
    let raw = row[1].require(Str?)?
    if raw != null { fields["raw_tweet"] = json.decode(raw)? }
    print (json.encode(fields)?)
  }
}

proc run_action(dir: Path, kind: migration.Kind, action: Action) -> Result[Unit, Error] {
  if action == Init { return migration.initialize(dir, kind) }
  let path = dir / (if kind == migration.Bookmarks { "bookmarks.db" } else { "likes.db" })
  guard path.is_file()? else { fail "Expected a regular archive database" }
  let write = action in [Seed, SavePage, SaveFolders, SaveState]
  let input = if write { json.decode(io.stdin_text()?)? } else { null }
  with db = sqlite.open(path, mode: if write { .ReadWrite } else { .ReadOnly }, busy_timeout: 5s)? {
    if write { db.begin(.Immediate)? } else { db.begin()? }
    let versions = db.query("SELECT value FROM meta WHERE key = 'schema_version'")?.rows
    guard versions.len() == 1 and versions[0][0] == "1" else { fail "Unsupported self archive schema version" }
    match action {
      Init => fail "Invalid store action"
      Seed => {
        let records = json.get(input, ["records"])?.require(List[Any])?
        let before = db.query("SELECT count(*) FROM posts")?.rows[0][0].require(Int)?
        save_page(db, Page(items: records, folder: null))?
        if kind == migration.Bookmarks {
          save_folders(db, json.get(input, ["folders"])?.require(List[store.Folder])?)?
        }
        let state = json.get(input, ["state"], null)
        if state != null {
          let _ = db.execute("INSERT OR IGNORE INTO scan_state (key, json) VALUES ('scan', ?)", [json.encode(state)?])?
        }
        let after = db.query("SELECT count(*) FROM posts")?.rows[0][0].require(Int)?
        let added = after - before
        print (json.encode({records: after, added, updated: records.len() - added})?)
      }
      SavePage => save_page(db, input.require(Page)?)?
      SaveFolders => save_folders(db, input.require(List[store.Folder])?)?
      SaveState => {
        let _ = db.execute("INSERT OR REPLACE INTO scan_state (key, json) VALUES ('scan', ?)", [json.encode(input.require(Map[Any])?)?])?
      }
      Posts => posts(db)?
      Folders => {
        for row in db.query("SELECT id, name FROM folders ORDER BY inserted, rowid")?.rows {
          print (json.encode(store.Folder(id: row[0].require(Str)?, name: row[1].require(Str)?))?)
        }
      }
      State => {
        let rows = db.query("SELECT json FROM scan_state WHERE key = 'scan'")?.rows
        if !rows.is_empty() { print (rows[0][0].require(Str)?) }
      }
    }
    db.commit()?
    Ok(())
  }
}

if args.len() != 3 { eprint "Usage: collection.xsh DIRECTORY bookmarks|likes ACTION"; exit 2 }
if let Err(e) = run_action(fp"{args[0]}", args[1].require(migration.Kind)?, args[2].require(Action)?) {
  eprint (e.message)
  exit 1
}
