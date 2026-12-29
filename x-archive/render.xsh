##! Render an existing bookmarks or likes export entirely from disk.

use feed
use html
use model

enum Mode: Str { Media = "media", TextOnly = "text-only" }
type Manifest = Map[Map[Any]]

pure extension(item: Any) -> Str {
  let kind = html.field(item, ["type"])
  if kind == "animated_gif" { return "mp4" }
  let photo = kind in ["", "photo"]
  var url = html.field(item, ["url"])
  if !photo {
    let variants = model.items(item, ["variants"]) |> where { html.field(., ["content_type"]) == "video/mp4" } |> sort-by(desc: true) { model.count(., ["bitrate"]) ?? 0 }
    url = if variants.is_empty() { "" } else { html.field(variants[0], ["url"]) }
  }
  let found = rx"\.([0-9A-Za-z]{2,5})(?:\?|$)".captures(url)
  if found.len() > 1 { found[1].lower() } else if photo { "jpg" } else { "mp4" }
}

proc files(folder: Path, manifest: Manifest, post: Any, id: Str) -> Result[Map[feed.File], Error] {
  var out: Map[feed.File] = {}
  for suffix in ["", "_quoted"] {
    let source = if suffix == "" { post } else { json.get(post, ["quoted_tweet"], null) }
    for index, item in model.items(source, ["media"]) {
      let base = f"{id}{suffix}_{index}"
      let entry = manifest.get(base) ?? {}
      let filename = feed.or_else(html.field(entry, ["filename"]), f"{base}.{extension(item)}")
      let status = html.field(entry, ["status"])
      let src = f"media/{filename}"
      let problem = if status in ["failed", "skipped"] {
        feed.or_else(html.field(entry, ["error"]), f"{status} during collection")
      } else if rx"^[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+$".matches(filename) and (folder / src).exists()? { "" } else { "not archived" }
      out[base] = feed.File(src:, problem:)
    }
  }
  out
}

proc notes(folder: Path, meta: Any) -> Result[Str, Error] {
  let collection = json.get(meta, ["collection"], null).require(Map[Any]) ?? {}
  var labels: List[Str] = []
  for {key, value} in collection {
    if key != "reason" {
      if let Ok(label) = value.require(Str) { labels += [f"{key} {label}"] }
    }
  }
  var parts: List[Str] = []
  if !labels.is_empty() {
    let reason = html.field(collection, ["reason"])
    parts += ["Collection: " + labels.join(", ") + (if reason == "" { "" } else { f" ({reason})" })]
  }
  if let Ok(debug) = json.read(folder / "debug.json") {
    let failed = model.items(debug, ["media", "failed"]).len()
    let skipped = model.items(debug, ["media", "skipped"]).len()
    if failed > 0 { parts += [f"{failed} media file(s) failed to download"] }
    if skipped > 0 { parts += [f"{skipped} media file(s) skipped"] }
  }
  parts += ["Metrics are snapshots observed at capture time."]
  feed.esc(parts.join(" · "))
}

# A whole archive can exceed the JSON decoder's four million events. Decode
# each post independently and leave unrelated top-level fields in SQLite.
proc post_at(db: SqliteDb, index: Int) -> Result[Map[Any], Error] {
  let row = db.query("SELECT body FROM posts WHERE n=?", [index])?.rows[0]
  json.decode(row[0].require(Str)?)?.require(Map[Any])?
}

proc render(folder: Path, output: Path, mode: Mode) -> Result[Unit, Error] {
  let path = if (folder / "likes.json").exists()? { folder / "likes.json" } else { folder / "bookmarks.json" }
  guard path.exists()? else { fail f"no likes.json or bookmarks.json in {folder}" }
  let db = sqlite.memory()?
  defer { db.close() }
  let data = path.read_text()?
  let header = db.query("""
    SELECT CASE WHEN json_type(?1, '$.likes') IS NULL THEN 'bookmarks' ELSE 'likes' END,
           coalesce(json_type(?1, '$.likes'), json_type(?1, '$.bookmarks'), ''),
           ?1 -> '$.export_metadata', ?1 -> '$.media_manifest'
    WHERE json_valid(?1)
  """, [data])?.rows
  guard !header.is_empty() else { fail f"invalid JSON in {path}" }
  let kind = header[0][0].require(Str)?
  guard header[0][1] == "array" else { fail f"{path} carries no likes or bookmarks array" }
  let meta = json.decode(header[0][2].require(Str?)? ?? "{}")?
  let entries = json.decode(header[0][3].require(Str?)? ?? "[]")?.require(List[Any]) ?? []
  let _ = db.execute("CREATE TABLE posts (n INTEGER PRIMARY KEY, body TEXT NOT NULL)")?
  let _ = db.execute("INSERT INTO posts SELECT key, value FROM json_each(?, ?)", [data, f"$.{kind}"])?
  let size = db.query("SELECT COUNT(*) FROM posts")?.rows[0][0].require(Int)?
  let assets = json.read(process.script_path()?.resolve()?.parent() / "../x-archive-core/src/render-assets.json")?.require(feed.Assets)?
  var manifest: Manifest = {}
  for item in entries {
    let name = html.field(item, ["filename"])
    if name != "" { manifest[rx"\.[^.]+$".replace(name, with: "")] = item.require(Map[Any])? }
  }
  var conversations: Map[Int] = {}
  var visible = 0
  for index in range(size) {
    let post = post_at(db, index)?
    let id = html.field(post, ["conversation_id"])
    conversations[id] = (conversations.get(id) ?? 0) + 1
    if html.field(post, ["status"]) != "unavailable" { visible += 1 }
  }
  let page = feed.Page(assets:, handle: "", picture: "", conversations:, text_only: mode == TextOnly)
  let count = model.count(meta, ["stats", "total_posts"]) ?? 0
  let total = html.number(if count == 0 { size } else { count })
  let available = model.count(meta, ["stats", "available_posts"]) ?? visible
  let unavailable = model.count(meta, ["stats", "unavailable_posts"]) ?? (size - available)
  let exported = feed.esc(feed.or_else(html.field(meta, ["exported_at"]), "unknown date"))
  let articles: List[Str] = collect {
    for index in range(size) {
      let post = post_at(db, index)?
      let id = feed.or_else(html.field(post, ["tweet_id"]), "?")
      let media: Map[feed.File] = if page.text_only { {} } else { files(folder, manifest, post, id)? }
      yield feed.article(page, post, id, media, false)
    }
  }
  let body = [
    "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n",
    f"<title>X {kind} archive — archive</title>\n<style>{assets.css.join("\n")}</style>\n</head>\n<body>\n",
    f"<header class=\"topbar\"><div class=\"topbar-inner\"><div class=\"logo\" style=\"background:#16181c\">{assets.x_logo}</div>",
    f"<div><h1>X {kind} archive</h1><p>{kind} archive · {total} posts · exported {exported}</p></div></div></header>\n",
    "<main class=\"feed\">\n", articles.join(""),
    f"</main><footer class=\"footer\">End of the archive · {total} posts ({html.number(available)} available, {html.number(unavailable)} unavailable)<br>",
    notes(folder, meta)?, "<br>Generated by the local X Archive exporter — static page; one small inline script powers the media lightbox and the thread viewer.</footer>\n",
    assets.lightbox_html.join("\n"), assets.thread_html.join("\n"), "</body>\n</html>\n",
  ].join("")
  output.write_atomic(body)?
  print (json.encode({posts: size, bytes: body.byte_len()})?)
}

if args.len() != 3 { eprint "Usage: render.xsh FOLDER OUTPUT media|text-only"; exit 2 }
if let Err(e) = render(fp"{args[0]}", fp"{args[1]}", args[2].require(Mode)?) {
  eprint (e.message)
  exit 1
}
