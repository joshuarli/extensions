##! Render archive.html, a feed page that shows the files beside it.

use control
use html
use model
use output
use store

type Assets = {css: List[Str], x_logo: Str, icon_reply: Str, icon_retweet: Str, icon_like: Str, icon_views: Str, icon_bookmark: Str, icon_repost_header: Str, icon_play: Str, icon_thread: Str, x_link: Str, thread_html: List[Str], lightbox_html: List[Str]}
type Page = {assets: Assets, handle: Str, picture: Str, conversations: Map[Int]}
type File = {src: Str, problem: Str}

const LINK = rx"<a [^>]*>[^<]*</a>"
const PICTURES = ["gif", "jpeg", "jpg", "png", "webp"]

pure esc(value: Str) -> Str { html.escape(value).replace("'", with: "&#x27;") }

pure hue(seed: Str) -> Str {
  var value = 0
  for letter in seed { value = (value * 131 + (letter.ord() ?? 0)) % 360 }
  f"hsl({value} 55% 38%)"
}

pure initials(name: Str) -> Str {
  let parts = name.words()
  return "?" if parts.is_empty()
  (parts[0][..1] + (if parts.len() > 1 { parts[-1][..1] } else { "" })).upper()
}

pure avatar(page: Page, author: Any, size: Int) -> Str {
  let handle = html.field(author, ["screen_name"])
  let name = if html.field(author, ["name"]) != "" { html.field(author, ["name"]) } else if handle != "" { handle } else { "?" }
  let style = f"width:{size}px;height:{size}px;flex-basis:{size}px"
  if page.picture != "" and handle.lower() == page.handle.lower() {
    return f"<div class=\"avatar\" style=\"{style}\"><img loading=\"lazy\" decoding=\"async\" src=\"{esc(page.picture)}\" alt=\"{esc(name)}\"></div>"
  }
  f"<div class=\"avatar\" style=\"background:{hue(if handle == "" { "unknown" } else { handle })};{style}\">{esc(initials(name))}</div>"
}

pure tagged(value: Str, pattern: Regex, names: Map[Bool], kind: Str, base: Str) -> Str {
  [if part.hit { part.text } else { marked(part.text, pattern, names, kind, base) } for part in html.pieces(value, LINK)].join("")
}

pure marked(value: Str, pattern: Regex, names: Map[Bool], kind: Str, base: Str) -> Str {
  [if piece.hit and piece.text[1..] in names { f"<a class=\"{kind}\" href=\"{base}{esc(piece.text[1..])}\" rel=\"noopener\">{esc(piece.text)}</a>" } else { piece.text } for piece in html.pieces(value, pattern)].join("")
}

pure bare(label: Str) -> Str { rx"/$".replace(rx"^http://".replace(rx"^https://".replace(label, with: ""), with: ""), with: "") }

pure linked(value: Str, entities: Any, people: Bool) -> Str {
  var out = esc(value)
  var urls: Map[Any] = {}
  for item in model.items(entities, ["urls"]) {
    let raw = html.field(item, ["url"])
    let href = if html.field(item, ["expanded_url"]) == "" { raw } else { html.field(item, ["expanded_url"]) }
    if raw != "" and rx"^https?://".matches(href) {
      urls[raw] = {raw, href, label: if html.field(item, ["display_url"]) == "" { href } else { html.field(item, ["display_url"]) }}
    }
  }
  for spec in urls.values() |> sort-by(desc: true) { html.field(., ["raw"]).count_chars() } {
    let label = bare(html.field(spec, ["label"]))
    let short = if label.count_chars() > 60 { label[..60] } else { label }
    out = out.replace(esc(html.field(spec, ["raw"])), with: f"<a href=\"{esc(html.field(spec, ["href"]))}\" rel=\"noopener\">{esc(short)}</a>")
  }
  return out if !people
  let mentions = {[html.field(item, ["screen_name"])]: true for item in model.items(entities, ["mentions"])}
  let hashtags = {[tag.require(Str) ?? ""]: true for tag in model.items(entities, ["hashtags"])}
  if ! mentions.is_empty() { out = tagged(out, rx"@\w{1,20}", mentions, "mention", "https://x.com/") }
  if ! hashtags.is_empty() { out = tagged(out, rx"#\w{1,80}", hashtags, "hashtag", "https://x.com/hashtag/") }
  out
}

pure gallery(page: Page, media: List[Any], base: Str, files: Map[File]) -> Str {
  return "" if media.is_empty()
  var out = [f"<div class=\"media m{if media.len() > 4 { 4 } else { media.len() }}\" data-gallery>"]
  for index, item in media {
    let kind = match html.field(item, ["type"]) {
      "photo" => "photo"
      "animated_gif" => "gif"
      else => "video"
    }
    let name = f"{base}_{index}"
    let file = files.get(name) ?? File(src: f"media/{name}.{if kind == "photo" { "jpg" } else { "mp4" }}", problem: "not archived")
    if file.problem != "" {
      out += [f"<div class=\"unavailable-media\" style=\"padding:8px;border:1px dashed var(--border);border-radius:8px;color:var(--muted);font-size:13px\">Media not archived: {esc(file.problem)} ({esc(file.src)})</div>"]
      continue
    }
    let alt = esc(html.field(item, ["alt_text"]))
    let label = if alt != "" { alt } else if kind == "photo" { "Open photo" } else if kind == "gif" { "Play GIF" } else { "Play video" }
    let src = esc(file.src)
    out += [f"<a class=\"item\" href=\"{src}\" data-type=\"{kind}\" data-alt=\"{alt}\" aria-label=\"{label}\">"]
    out += [match kind {
      "photo" => f"<img loading=\"lazy\" decoding=\"async\" alt=\"{alt}\" src=\"{src}\">"
      "gif" => f"<video preload=\"none\" muted loop playsinline src=\"{src}\"></video><span class=\"badge-gif\">GIF</span>"
      else => f"<video preload=\"none\" src=\"{src}\"></video><span class=\"play\">{page.assets.icon_play}</span>"
    }, "</a>"]
  }
  out += ["</div>"]
  out.join("")
}

pure metric(icon: Str, post: Any, key: Str) -> Str {
  f"<span class=\"metric\">{icon}<span>{html.number(model.count(post, ["metrics", key]) ?? 0)}</span></span>"
}

pure or_else(first: Str, second: Str) -> Str { if first == "" { second } else { first } }

pure quote(page: Page, quoted: Any, id: Str, files: Map[File], context: Bool) -> Str {
  return "" if quoted == null
  return "<div class=\"quoted\"><div class=\"unavailable\">This quote post is unavailable.</div></div>" if html.field(quoted, ["status"]) == "unavailable"
  let author = json.get(quoted, ["author"], null)
  let handle = html.field(author, ["screen_name"])
  let icons = page.assets
  [
    "<div class=\"quoted\"><div class=\"post\" style=\"padding:0;border:0\">", avatar(page, author, 28), "<div class=\"post-body\">",
    f"<div class=\"p-head\"><span class=\"p-name\">{esc(or_else(or_else(html.field(author, ["name"]), handle), "?"))}</span>",
    f"<span class=\"p-handle\">@{esc(or_else(handle, "unknown"))}</span><span class=\"dot\">·</span>",
    f"<span class=\"p-time\">{html.stamp(model.text(quoted, ["created_at"]))}</span></div>",
    f"<div class=\"p-text quoted-text\">{linked(html.field(quoted, ["full_text"]), json.get(quoted, ["entities"], null), false)}</div>",
    if context { "" } else { gallery(page, model.items(quoted, ["media"]), f"{id}_quoted", files) },
    "<div class=\"metrics\" style=\"max-width:280px\">",
    metric(icons.icon_reply, quoted, "replies"), metric(icons.icon_retweet, quoted, "retweets"), metric(icons.icon_like, quoted, "likes"),
    "</div></div></div></div>",
  ].join("")
}

pure card(value: Any) -> Str {
  return "" if value == null
  let title = html.field(value, ["title"])
  let description = html.field(value, ["description"])
  let url = html.field(value, ["url"])
  let bindings: Map[Any] = json.get(value, ["bindings"], null).require(Map[Any]) ?? {}
  let choices = [f"<li>{esc(choice.require(Str) ?? "")}</li>" for {key, value: choice} in bindings if rx"^poll\d+_choice\d+$".matches(key)].join("")
  return "" if title == "" and description == "" and url == "" and choices == ""
  let parts = [
    if title == "" { "" } else { f"<div class=\"p-name\">{esc(title)}</div>" },
    if description == "" { "" } else { f"<div class=\"p-text\">{esc(description)}</div>" },
    if choices == "" { "" } else { f"<ul class=\"card-choices\">{choices}</ul>" },
  ]
  let block = f"<div class=\"quoted\" style=\"margin-top:8px;padding:10px;border:1px solid var(--border);border-radius:12px\">{parts.join("")}</div>"
  if rx"^https?://".matches(url) { f"<a href=\"{esc(url)}\" rel=\"noopener\" style=\"display:block;text-decoration:none;color:inherit\">{block}</a>" } else { block }
}

pure article(page: Page, post: Any, id: Str, files: Map[File], context: Bool) -> Str {
  let icons = page.assets
  let author = json.get(post, ["author"], null)
  let handle = html.field(author, ["screen_name"])
  let name = or_else(html.field(author, ["name"]), handle) |> or_else(_, "?")
  let conversation = html.field(post, ["conversation_id"])
  let parent = html.field(post, ["in_reply_to_tweet_id"])
  let created = html.epoch(model.text(post, ["created_at"]))
  let available = html.field(post, ["status"]) != "unavailable"
  var out = [
    f"<article class=\"{if context { "post context-post" } else { "post" }}\" id=\"post-{id}\" data-tweet=\"{id}\" data-conversation=\"{esc(conversation)}\" data-sort-index=\"{esc(html.field(post, ["sort_index"]))}\" data-parent=\"{esc(parent)}\" data-created-ms=\"{if created == null { "" } else { f"{created}" }}\">",
    avatar(page, author, 40), "<div class=\"post-body\">",
  ]
  if html.field(post, ["repost_of"]) != "" {
    let by = or_else(html.field(post, ["reposted_by", "name"]), html.field(post, ["reposted_by", "screen_name"])) |> or_else(_, name)
    out += [f"<div class=\"rp\">{icons.icon_repost_header}<span><b>{esc(by)}</b> reposted</span></div>"]
  }
  if parent != "" { out += [f"<div class=\"reply-note\">Replying to <a href=\"{icons.x_link}{esc(parent)}\" rel=\"noopener\">post {esc(parent)}</a></div>"] }
  let source = html.field(post, ["source"])
  if available and source != "" { out += [f"<div class=\"reply-note\">via {esc(source)}</div>"] }
  let recipient = html.field(post, ["in_reply_to_user_id"])
  if recipient != "" { out += [f"<div class=\"reply-note\">to user {esc(recipient)}</div>"] }
  let verified = json.get(author, ["verified"], null) == true
  out += [
    f"<div class=\"p-head\"><span class=\"p-name\">{esc(name)}</span>",
    if verified { "<span title=\"Verified\" style=\"color:var(--accent)\">✓</span>" } else { "" },
    if context { " <span class=\"context-note\">thread context</span>" } else { "" },
    f"<span class=\"p-handle\">@{esc(or_else(handle, "unknown"))}<span class=\"dot\"> · </span><a href=\"{icons.x_link}{id}\" rel=\"noopener\"><span class=\"p-time\">{html.stamp(model.text(post, ["created_at"]))}</span></a></span></div>",
  ]
  if available {
    out += [
      f"<div class=\"p-text\">{linked(html.field(post, ["full_text"]), json.get(post, ["entities"], null), true)}</div>",
      if context { "" } else { gallery(page, model.items(post, ["media"]), id, files) },
      quote(page, json.get(post, ["quoted_tweet"], null), id, files, context),
      card(json.get(post, ["card"], null)),
      "<div class=\"metrics\">",
      metric(icons.icon_reply, post, "replies"), metric(icons.icon_retweet, post, "retweets"), metric(icons.icon_like, post, "likes"), metric(icons.icon_bookmark, post, "bookmarks"),
      f"<span class=\"metric views\">{icons.icon_views}<span>{html.number(model.count(post, ["metrics", "views"]) ?? 0)}</span></span></div>",
    ]
  } else {
    out += [f"<div class=\"unavailable\">{esc(or_else(html.field(post, ["unavailable_reason"]), "This post is unavailable."))}</div>"]
  }
  if !context and conversation != "" and (parent != "" or (page.conversations.get(conversation) ?? 1) > 1) {
    out += [f"<button class=\"thread-btn\" data-thread=\"{esc(conversation)}\">{icons.icon_thread}Thread</button>"]
  }
  out += ["</div></article>"]
  out.join("")
}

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

proc articles(archive: store.Store, page: Page, sink: output.Sink, own: Bool) {
  var last = 0
  while true {
    let rows = archive.db.query("SELECT n, id, json FROM view WHERE own = ? AND n > ? ORDER BY n LIMIT 500", [own, last])?.rows
    return Ok(()) if rows.is_empty()
    let ids = json.encode([row[1].require(Str)? for row in rows])?
    let listed = sqlite.rows(archive.db, "SELECT name, filename, status, error FROM jobs WHERE tweet_id IN (SELECT value FROM json_each(?))", [if own { ids } else { "[]" }])?
    var files: Map[File] = {}
    for row in listed {
      let src = f"media/{html.field(row, ["filename"])}"
      let status = html.field(row, ["status"])
      let problem = if status in ["skipped", "failed"] { or_else(html.field(row, ["error"]), f"{status} during collection") } else if (archive.dir / src).exists() { "" } else { "not archived" }
      files[html.field(row, ["name"])] = File(src:, problem:)
    }
    let parts = [article(page, json.decode(row[2].require()?)?, row[1].require()?, files, !own) for row in rows]
    output.append(sink, parts.join(""))
    last = rows[-1][0].require(Int)?
  }
}

proc body(run_: control.Run, archive: store.Store, sink: output.Sink, meta: Map[Any], offline: Bool) {
  let assets = json.read((module.path() ?? p"render.xsh").parent() / "../x-archive-core/src/render-assets.json")?.require(Assets)?
  let profile = json.get(meta, ["profile"], null)
  let handle = or_else(html.field(profile, ["screen_name"]), html.field(meta, ["requested_profile"]))
  let name = or_else(html.field(profile, ["name"]), or_else(handle, "X archive")).trim()
  let folder = archive.dir / "media"
  let large = rx"_normal(\.[A-Za-z0-9]+)$".replace(html.field(profile, ["profile_image_url"]), with: "_400x400$1")
  let banner_url = html.field(profile, ["banner_url"])
  let photo = picture(run_, folder, "profile", large, offline)?
  let banner = picture(run_, folder, "cover", if banner_url == "" { "" } else { f"{banner_url}/1500x500" }, offline)?
  let total = html.number(stat(meta, "total_posts"))
  let rows = archive.db.query("SELECT COALESCE(json_extract(json, '$.conversation_id'), ''), COUNT(*) FROM view GROUP BY 1")?.rows
  var conversations: Map[Int] = {[row[0].require(Str)?]: row[1].require(Int)? for row in rows}
  let page = Page(assets:, handle:, picture: photo, conversations:)
  let description = html.field(profile, ["description"])
  let followers = model.count(profile, ["followers_count"]) ?? 0
  output.append(sink, [
    "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n",
    f"<title>{esc(name)} — archive</title>\n<style>{assets.css.join("\n")}</style>\n</head>\n<body>\n",
    f"<header class=\"topbar\"><div class=\"topbar-inner\"><div class=\"logo\" style=\"background:#16181c\">{assets.x_logo}</div>",
    f"<div><h1>{esc(name)}</h1><p>archive · {total} posts · exported {html.field(meta, ["exported_at"])}</p></div></div></header>\n",
    if banner == "" { "<div class=\"banner\"></div>\n" } else { f"<div class=\"banner\"><img loading=\"lazy\" decoding=\"async\" src=\"{esc(banner)}\" alt=\"\"></div>\n" },
    f"<section class=\"profile\"><div class=\"avatar-lg\" style=\"background:{hue(or_else(handle, name))}\">",
    if photo == "" { initials(name) |> esc(_) } else { f"<img loading=\"lazy\" decoding=\"async\" src=\"{esc(photo)}\" alt=\"{esc(name)}\">" },
    f"</div><div class=\"name\">{esc(name)}</div><div class=\"handle\">@{esc(handle)}</div>",
    if description == "" { "" } else { f"<div class=\"bio\">{esc(description)}</div>" },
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
    f"<br>{esc(notes.join(" · "))}<br>Generated by the local X Archive exporter — static page; one small inline script powers the media lightbox and the thread viewer.</footer>\n",
    assets.lightbox_html.join("\n"), assets.thread_html.join("\n"), "</body>\n</html>\n",
  ].join(""))
}

## Write archive.html from the view, after posts.json.
export proc write(run_: control.Run, archive: store.Store, meta: Map[Any], offline: Bool) -> Result[Unit, Error] {
  let sink = output.create(archive.dir / "archive.html")?
  output.publish(sink, body(run_, archive, sink, meta, offline))
}
