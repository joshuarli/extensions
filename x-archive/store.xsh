##! Read the existing self-archive SQLite stores.

## One serialized post and its optional original X payload.
export type Post = {json: Str, raw_tweet: Str?}
## One bookmark folder in insertion order.
export type Folder = {id: Str, name: Str}
## The persisted contents of a self archive.
export type Snapshot = {posts: List[Post], folders: List[Folder], state_json: Str?}

## Read a version 1 store without changing it.
export proc read(file: Path) -> Result[Snapshot, Error] {
  with db = sqlite.open(file, mode: .ReadOnly)? {
    db.begin()
    let version = db.query("SELECT value FROM meta WHERE key = 'schema_version'")?.rows
    if version.len() != 1 or version[0][0] != "1" { fail "Unsupported self archive schema version" }
    var posts: List[Post] = []
    # A SQLite response is bounded to 16 MiB. Keep raw payloads out of the ordering query.
    for ref in db.query("SELECT rowid FROM posts ORDER BY inserted, rowid")?.rows {
      let row = db.query("SELECT json, raw_tweet FROM posts WHERE rowid=?", [ref[0].require(Int)?])?.rows[0]
      let post_json = row[0].require(Str)?
      let _ = json.decode(post_json)?.require(Map[Any])?
      let raw_text = row[1].require(Str?)?
      if raw_text != null { let _ = json.decode(raw_text)? }
      posts += [Post(json: post_json, raw_tweet: raw_text)]
    }
    var folders: List[Folder] = []
    for row in db.query("SELECT id, name FROM folders ORDER BY inserted")?.rows {
      folders += [Folder(id: row[0].require(Str)?, name: row[1].require(Str)?)]
    }
    let states = db.query("SELECT json FROM scan_state WHERE key = 'scan'")?.rows
    var state_json: Str? = null
    if !states.is_empty() {
      let text = states[0][0].require(Str)?
      let _ = json.decode(text)?
      state_json = text
    }
    db.commit()
    Snapshot(posts:, folders:, state_json:)
  }
}
