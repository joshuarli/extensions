##! Build the exported view of an archive and publish files atomically.

use model
use store

## A picture or video to save. index counts within the post.
export type Job = {name: Str, tweet_id: Str, index: Int, url: Str, filename: Str, status: Str?, bytes: Int?, sha256: Str?, error: Str?}
## A file being written beside its destination.
export type Sink = {file: FsFile, staged: Path, target: Path}
type Media = {jobs: List[Job], missing: Int}

const TABLES = [
  "DROP TABLE IF EXISTS temp.view",
  "DROP TABLE IF EXISTS temp.jobs",
  "CREATE TEMP TABLE view (n INTEGER PRIMARY KEY, own INTEGER NOT NULL, id TEXT NOT NULL UNIQUE, json TEXT NOT NULL)",
  "CREATE TEMP TABLE jobs (n INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, tweet_id TEXT NOT NULL, \"index\" INTEGER NOT NULL, url TEXT NOT NULL, filename TEXT NOT NULL, status TEXT, bytes INTEGER, sha256 TEXT, error TEXT)",
]

## Rows read at a time. SQLite answers are limited to 16 MiB.
export const BATCH = 100

pure picture_format(url: Str) -> Str {
  let found = rx"\.([A-Za-z0-9]{2,5})$".captures(url.split("?")[0])
  let format = if found.len() > 1 { found[1].lower() } else { "jpg" }
  if format == "jpeg" { "jpg" } else if format in ["png", "webp", "gif", "mp4"] { format } else { "jpg" }
}

## The largest MP4 of a video.
export pure best(media: Any) -> Str? {
  let mp4 = model.items(media, ["variants"]) |> where { model.text(., ["content_type"]) == "video/mp4" and (model.text(., ["url"]) ?? "") != "" }
  let ranked = mp4 |> sort-by(desc: true) { model.count(., ["bitrate"]) ?? 0 }
  if ranked.is_empty() { null } else { model.text(ranked[0], ["url"]) }
}

pure files(items: List[Any], id: Str, infix: Str) -> Media {
  var out = Media([], 0)
  for index, item in items {
    let kind = model.text(item, ["type"])
    let url = if kind == "photo" { model.text(item, ["url"]) } else { best(item) }
    if url == null {
      out.missing += 1
      continue
    }
    let name = f"{id}{infix}_{index}"
    let format = if kind == "photo" { picture_format(url) } else { "mp4" }
    out.jobs += [Job(name:, tweet_id: id, index:, url:, filename: f"{name}.{format}", status: null, bytes: null, sha256: null, error: null)]
  }
  out
}

pure media(post: model.Post, id: Str) -> Media {
  return Media([], 0) if json.get(post, ["status"], "") != "available"
  let own = files(model.items(post, ["media"]), id, "")
  let quoted = files(model.items(post, ["quoted_tweet", "media"]), id, "_quoted")
  Media(own.jobs + quoted.jobs, own.missing + quoted.missing)
}

proc fill(archive: store.Store) -> Result[Map[Int], Error] {
  let db = archive.db
  var out: Map[Int] = {total: 0, available: 0, media: 0, missing: 0, context: 0}
  var last = ""
  while true {
    let rows = db.query(
      "SELECT tweet_id, json, raw_tweet FROM posts WHERE target_user_id = ?1 AND (?2 = '' OR (LENGTH(tweet_id), tweet_id) < (LENGTH(?2), ?2)) ORDER BY LENGTH(tweet_id) DESC, tweet_id DESC LIMIT ?3",
      [archive.user, last, BATCH],
    )?.rows
    break when rows.is_empty()
    for row in rows {
      let id = row[0].require(Str)?
      let raw = model.unpack_raw(row[2].require(Str?)?)?
      let kept = json.decode(row[1].require()?)?.require(Map[Any])?
      let post = model.rederive(kept, if raw == null { null } else { json.decode(raw)? }).remove("folder_ids")
      let found = media(post, id)
      let _ = db.execute("INSERT INTO view (own, id, json) VALUES (1, ?, ?)", [id, json.encode(post)?])?
      for job in found.jobs {
        let _ = db.execute("INSERT INTO jobs (name, tweet_id, \"index\", url, filename) VALUES (?, ?, ?, ?, ?)", [job.name, id, job.index, job.url, job.filename])?
      }
      out["total"] += 1
      if json.get(post, ["status"], "") == "available" { out["available"] += 1 }
      out["media"] += found.jobs.len()
      out["missing"] += found.missing
      last = id
    }
  }
  let _ = db.execute(
    "INSERT INTO view (own, id, json) SELECT 0, tweet_id, json_remove(json, '$.folder_ids') FROM context_posts WHERE target_user_id = ?1 AND tweet_id NOT IN (SELECT tweet_id FROM posts WHERE target_user_id = ?1) ORDER BY LENGTH(tweet_id) DESC, tweet_id DESC",
    [archive.user],
  )?
  out["context"] = db.query("SELECT COUNT(*) FROM view WHERE own = 0")?.rows[0][0].require(Int)?
  out
}

## Read every post again from its X payload into the view and jobs tables. Returns totals.
export proc prepare(archive: store.Store) -> Result[Map[Int], Error] {
  for sql in TABLES { let _ = archive.db.execute(sql)? }
  archive.db.begin()
  let totals = fill(archive)
  if totals is Err(_) { archive.db.rollback() } else { archive.db.commit() }
  totals
}

## Every media job, in post order.
export proc jobs(archive: store.Store) -> Result[List[Job], Error] {
  sqlite.rows(archive.db, "SELECT name, tweet_id, \"index\", url, filename, status, bytes, sha256, error FROM jobs ORDER BY n")?.require()?
}

## Start a file beside its destination.
export proc create(target: Path) -> Result[Sink, Error] {
  let staged = fs.temp_sibling(target)?
  Sink(file: fs.open_file(staged, create: true, exclusive: true)?, staged:, target:)
}

## Append text to a file being written.
export proc append(sink: Sink, text: Str) -> Result[Unit, Error] { sink.file.write_at(sink.file.size()?, text) }

## Put a finished file in place, or remove it when writing failed.
export proc publish(sink: Sink, outcome: Result[Unit, Error]) -> Result[Unit, Error] {
  if let Err(e) = outcome {
    sink.staged.remove()
    return Err(e)
  }
  sink.file.sync()
  sink.file.close()
  let placed = sink.staged.rename(to: sink.target, overwrite: true)
  if placed is Err(_) { sink.staged.remove() }
  placed
}

proc posts(archive: store.Store, sink: Sink, own: Bool) {
  let table = if own { "posts" } else { "context_posts" }
  var last = 0
  var separator = "\n"
  while true {
    let rows = archive.db.query(
      f"SELECT n, view.json, {table}.raw_tweet FROM view JOIN {table} ON target_user_id = ? AND tweet_id = id WHERE own = ? AND n > ? ORDER BY n LIMIT ?",
      [archive.user, own, last, BATCH],
    )?.rows
    return Ok(()) if rows.is_empty()
    let chunk: List[Str] = collect {
      for row in rows {
        let text = row[1].require(Str)?
        let raw = model.unpack_raw(row[2].require(Str?)?)?
        let extra = if raw == null { "" } else { f",\"raw_tweet\":{raw}" }
        yield @[separator, text.byte_slice(0, text.byte_len() - 1), extra, "}"]
        separator = ",\n"
        last = row[0].require(Int)?
      }
    }
    append(sink, chunk.join(""))
  }
}

pure manifest(job: Job) -> Map[Any] {
  var out: Map[Any] = {tweet_id: job.tweet_id, index: job.index, filename: job.filename, url: job.url, status: job.status ?? "present"}
  if job.bytes != null { out["bytes"] = job.bytes }
  if job.sha256 != null { out["sha256"] = job.sha256 }
  if job.error != null { out["error"] = job.error }
  out
}

proc body(archive: store.Store, sink: Sink, meta: Map[Any]) {
  append(sink, f"{{\n\"export_metadata\": {json.encode(meta)?},\n\"profile\": {json.encode(meta["profile"])?},\n\"posts\": [")
  posts(archive, sink, true)
  append(sink, "\n],\n\"context_posts\": [")
  posts(archive, sink, false)
  let lines = [json.encode(manifest(job))? for job in jobs(archive)?]
  append(sink, f"\n],\n\"media_manifest\": [\n{lines.join(",\n")}\n]\n}}\n")
}

## Write posts.json from the view.
export proc archive_json(archive: store.Store, meta: Map[Any]) -> Result[Unit, Error] {
  let sink = create(archive.dir / "posts.json")?
  publish(sink, body(archive, sink, meta))
}
