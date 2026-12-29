##! Render archive.html, a feed page that shows the files beside it.

use control
use feed
use html
use model
use output
use store

const PICTURES = ["gif", "jpeg", "jpg", "png", "webp"]

pure stat(meta: Map[Any], key: Str) -> Int { model.count(meta, ["stats", key]) ?? 0 }

proc picture(run_: control.Run, folder: Path, name: Str, url: Str, offline: Bool) -> Result[Str, Error] {
  if folder.exists() {
    for format in PICTURES {
      return f"media/{name}.{format}" when (folder / f"{name}.{format}").exists()
    }
  }
  return "" if offline or url == ""
  let found = rx"\.(gif|jpe?g|png|webp)(?:\?|$)".captures(url.lower())
  let file = f"{name}.{if found.len() > 1 { found[1] } else { "jpg" }}"
  match net.request({method: "GET", url, headers: [{name: "Accept", value: "image/*,*/*;q=0.8"}], timeout: 30s, fail_status: true}) {
    Ok(response) => {
      folder.mkdir()
      (folder / file).write_atomic(response.body)
      f"media/{file}"
    }
    Err(e) => {
      control.note(run_, f"Could not fetch the {name} picture: {e.message}")
      ""
    }
  }
}

proc articles(archive: store.Store, page: feed.Page, sink: output.Sink, own: Bool) {
  var last = 0
  while true {
    let rows = archive.db.query("SELECT n, id, json FROM view WHERE own = ? AND n > ? ORDER BY n LIMIT 500", [own, last])?.rows
    return Ok(()) if rows.is_empty()
    let ids = json.encode([row[1].require(Str)? for row in rows])?
    let listed = sqlite.rows(archive.db, "SELECT name, filename, status, error FROM jobs WHERE tweet_id IN (SELECT value FROM json_each(?))", [if own { ids } else { "[]" }])?
    var files: Map[feed.File] = {}
    for row in listed {
      let src = f"media/{html.field(row, ["filename"])}"
      let status = html.field(row, ["status"])
      let problem = if status in ["skipped", "failed"] { feed.or_else(html.field(row, ["error"]), f"{status} during collection") } else if (archive.dir / src).exists() { "" } else { "not archived" }
      files[html.field(row, ["name"])] = feed.File(src:, problem:)
    }
    let parts = [feed.article(page, json.decode(row[2].require()?)?, row[1].require()?, files, !own) for row in rows]
    output.append(sink, parts.join(""))
    last = rows[-1][0].require(Int)?
  }
}

proc body(run_: control.Run, archive: store.Store, sink: output.Sink, meta: Map[Any], offline: Bool) {
  let assets = json.read((module.path() ?? p"render.xsh").parent() / "../x-archive-core/src/render-assets.json")?.require(feed.Assets)?
  let profile = json.get(meta, ["profile"], null)
  let handle = feed.or_else(html.field(profile, ["screen_name"]), html.field(meta, ["requested_profile"]))
  let name = feed.or_else(html.field(profile, ["name"]), feed.or_else(handle, "X archive")).trim()
  let folder = archive.dir / "media"
  let large = rx"_normal(\.[A-Za-z0-9]+)$".replace(html.field(profile, ["profile_image_url"]), with: "_400x400$1")
  let banner_url = html.field(profile, ["banner_url"])
  let photo = picture(run_, folder, "profile", large, offline)?
  let banner = picture(run_, folder, "cover", if banner_url == "" { "" } else { f"{banner_url}/1500x500" }, offline)?
  let total = html.number(stat(meta, "total_posts"))
  let rows = archive.db.query("SELECT COALESCE(json_extract(json, '$.conversation_id'), ''), COUNT(*) FROM view GROUP BY 1")?.rows
  var conversations: Map[Int] = {[row[0].require(Str)?]: row[1].require(Int)? for row in rows}
  let page = feed.Page(assets:, handle:, picture: photo, conversations:, text_only: false)
  let description = html.field(profile, ["description"])
  let followers = model.count(profile, ["followers_count"]) ?? 0
  output.append(sink, [
    "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n",
    f"<title>{feed.esc(name)} — archive</title>\n<style>{assets.css.join("\n")}</style>\n</head>\n<body>\n",
    f"<header class=\"topbar\"><div class=\"topbar-inner\"><div class=\"logo\" style=\"background:#16181c\">{assets.x_logo}</div>",
    f"<div><h1>{feed.esc(name)}</h1><p>archive · {total} posts · exported {html.field(meta, ["exported_at"])}</p></div></div></header>\n",
    if banner == "" { "<div class=\"banner\"></div>\n" } else { f"<div class=\"banner\"><img loading=\"lazy\" decoding=\"async\" src=\"{feed.esc(banner)}\" alt=\"\"></div>\n" },
    f"<section class=\"profile\"><div class=\"avatar-lg\" style=\"background:{feed.hue(feed.or_else(handle, name))}\">",
    if photo == "" { feed.initials(name) |> feed.esc(_) } else { f"<img loading=\"lazy\" decoding=\"async\" src=\"{feed.esc(photo)}\" alt=\"{feed.esc(name)}\">" },
    f"</div><div class=\"name\">{feed.esc(name)}</div><div class=\"handle\">@{feed.esc(handle)}</div>",
    if description == "" { "" } else { f"<div class=\"bio\">{feed.esc(description)}</div>" },
    "<div class=\"meta\">", if followers > 0 { f"<span><b>{html.number(followers)}</b> followers</span>" } else { "" },
    f"<span><b>{total}</b> posts archived</span><span class=\"note\">cumulative archive</span></div></section>\n<main class=\"feed\">\n",
  ].join(""))
  articles(archive, page, sink, true)
  let context = stat(meta, "context_posts")
  if context > 0 {
    output.append(sink, "<div class=\"context-archive\" hidden>\n")
    articles(archive, page, sink, false)
    output.append(sink, "</div>\n")
  }
  let gaps = stat(meta, "context_failed") + stat(meta, "context_unreachable")
  let failed = archive.db.query("SELECT COUNT(*) FROM jobs WHERE status = 'failed'")?.rows[0][0].require(Int)?
  let skipped = archive.db.query("SELECT COUNT(*) FROM jobs WHERE status = 'skipped'")?.rows[0][0].require(Int)?
  let notes = [
    f"Collection: posts {html.field(meta, ["collection", "posts"])}, operation {html.field(meta, ["collection", "operation"])} ({html.field(meta, ["collection", "reason"])})",
    if failed > 0 { f"{failed} media file(s) failed to download" } else { "" },
    if skipped > 0 { f"{skipped} media file(s) skipped" } else { "" },
    "Metrics are snapshots observed at capture time.",
  ] |> where { . != "" }
  output.append(sink, [
    f"</main><footer class=\"footer\">End of the archive · {total} posts ({html.number(stat(meta, "available_posts"))} available, {html.number(stat(meta, "unavailable_posts"))} unavailable)",
    if context > 0 { f" · {html.number(context)} thread-context posts (text only)" } else { "" },
    if gaps > 0 { f" · {html.number(stat(meta, "context_failed"))} context pages failed, {html.number(stat(meta, "context_unreachable"))} unreachable" } else { "" },
    f"<br>{feed.esc(notes.join(" · "))}<br>Generated by the local X Archive exporter — static page; one small inline script powers the media lightbox and the thread viewer.</footer>\n",
    assets.lightbox_html.join("\n"), assets.thread_html.join("\n"), "</body>\n</html>\n",
  ].join(""))
}

## Write archive.html from the view, after posts.json.
export proc write(run_: control.Run, archive: store.Store, meta: Map[Any], offline: Bool) -> Result[Unit, Error] {
  let sink = output.create(archive.dir / "archive.html")?
  output.publish(sink, body(run_, archive, sink, meta, offline))
}
