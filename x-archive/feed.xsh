##! Shared offline post markup for profiles, bookmarks and likes.

use html
use model

## Icons and templates bundled with the archive.
export type Assets = {css: List[Str], x_logo: Str, icon_reply: Str, icon_retweet: Str, icon_like: Str, icon_views: Str, icon_bookmark: Str, icon_repost_header: Str, icon_play: Str, icon_thread: Str, x_link: Str, thread_html: List[Str], lightbox_html: List[Str]}
## Presentation settings and conversation sizes for one feed.
export type Page = {assets: Assets, handle: Str, picture: Str, conversations: Map[Int], text_only: Bool}
## A relative media path and any reason the item is unavailable.
export type File = {src: Str, problem: Str}

const LINK = rx"<a [^>]*>[^<]*</a>"

## Escape content and attribute values.
export pure esc(value: Str) -> Str { html.escape(value).replace("'", with: "&#x27;") }

## Stable avatar color for an account.
export pure hue(seed: Str) -> Str {
  var value = 0
  for letter in seed { value = (value * 131 + (letter.ord() ?? 0)) % 360 }
  f"hsl({value} 55% 38%)"
}

## First and last initials for the avatar.
export pure initials(name: Str) -> Str {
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
    let url = item.require(Str) ?? html.field(item, ["url"])
    let raw = or_else(url, html.field(item, ["raw"]))
    let href = or_else(html.field(item, ["expanded_url"]), or_else(url, html.field(item, ["href"])))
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
  let mentions = {[item.require(Str) ?? html.field(item, ["screen_name"])]: true for item in model.items(entities, ["mentions"])}
  let hashtags = {[tag.require(Str) ?? html.field(tag, ["text"])]: true for tag in model.items(entities, ["hashtags"])}
  if ! mentions.is_empty() { out = tagged(out, rx"@\w{1,20}", mentions, "mention", "https://x.com/") }
  if ! hashtags.is_empty() { out = tagged(out, rx"#\w{1,80}", hashtags, "hashtag", "https://x.com/hashtag/") }
  out
}

pure gallery(page: Page, media: List[Any], base: Str, files: Map[File]) -> Str {
  return "" if page.text_only or media.is_empty()
  var out = [f"<div class=\"media m{if media.len() > 4 { 4 } else { media.len() }}\" data-gallery>"]
  for index, item in media {
    let kind = match html.field(item, ["type"]) {
      "photo" => "photo"
      "" => "photo"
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

pure metric_number(post: Any, key: Str) -> Str {
  let count = model.count(post, ["metrics", key]) ?? (html.field(post, ["metrics", key]).replace(",", with: "").parse_int() ?? 0)
  html.number(count)
}

pure metric(icon: Str, post: Any, key: Str) -> Str {
  f"<span class=\"metric\">{icon}<span>{metric_number(post, key)}</span></span>"
}

## Use the second value for a missing or empty field.
export pure or_else(first: Str, second: Str) -> Str { if first == "" { second } else { first } }

pure quote(page: Page, quoted: Any, id: Str, files: Map[File], context: Bool) -> Str {
  return "" if (quoted.require(Map[Any]) ?? {}).is_empty()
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

## Render one post without fetching any resources.
export pure article(page: Page, post: Any, id: Str, files: Map[File], context: Bool) -> Str {
  let icons = page.assets
  let author = json.get(post, ["author"], null)
  let handle = html.field(author, ["screen_name"])
  let name = or_else(html.field(author, ["name"]), handle) |> or_else(_, "?")
  let conversation = html.field(post, ["conversation_id"])
  let parent = html.field(post, ["in_reply_to_tweet_id"])
  let created = html.epoch(model.text(post, ["created_at"]))
  let available = html.field(post, ["status"]) != "unavailable"
  var out = [
    f"<article class=\"{if context { "post context-post" } else { "post" }}\" id=\"post-{esc(id)}\" data-tweet=\"{esc(id)}\" data-conversation=\"{esc(conversation)}\" data-sort-index=\"{esc(html.field(post, ["sort_index"]))}\" data-parent=\"{esc(parent)}\" data-created-ms=\"{if created == null { "" } else { f"{created}" }}\">",
    avatar(page, author, 40), "<div class=\"post-body\">",
  ]
  if html.field(post, ["repost_of"]) != "" {
    let by = or_else(html.field(post, ["reposted_by", "name"]), html.field(post, ["reposted_by", "screen_name"])) |> or_else(_, name)
    out += [f"<div class=\"rp\">{icons.icon_repost_header}<span><b>{esc(by)}</b> reposted</span></div>"]
  }
  if parent != "" { out += [f"<div class=\"reply-note\">Replying to <a href=\"{icons.x_link}{esc(parent)}\" rel=\"noopener\">post {esc(parent)}</a></div>"] }
  let folders = [esc(folder.require(Str) ?? "") for folder in model.items(post, ["folders"]) if (folder.require(Str) ?? "") != ""]
  if !folders.is_empty() { out += [f"<div class=\"reply-note\">Folders: {folders.join(" · ")}</div>"] }
  let source = html.field(post, ["source"])
  if available and source != "" { out += [f"<div class=\"reply-note\">via {esc(source)}</div>"] }
  let recipient = html.field(post, ["in_reply_to_user_id"])
  if recipient != "" { out += [f"<div class=\"reply-note\">to user {esc(recipient)}</div>"] }
  let verified = json.get(author, ["verified"], null) == true
  out += [
    f"<div class=\"p-head\"><span class=\"p-name\">{esc(name)}</span>",
    if verified { "<span title=\"Verified\" style=\"color:var(--accent)\">✓</span>" } else { "" },
    if context { " <span class=\"context-note\">thread context</span>" } else { "" },
    f"<span class=\"p-handle\">@{esc(or_else(handle, "unknown"))}<span class=\"dot\"> · </span><a href=\"{icons.x_link}{esc(id)}\" rel=\"noopener\"><span class=\"p-time\">{html.stamp(model.text(post, ["created_at"]))}</span></a></span></div>",
  ]
  if available {
    out += [
      f"<div class=\"p-text\">{linked(html.field(post, ["full_text"]), json.get(post, ["entities"], null), true)}</div>",
      if context { "" } else { gallery(page, model.items(post, ["media"]), id, files) },
      quote(page, json.get(post, ["quoted_tweet"], null), id, files, context),
      card(json.get(post, ["card"], null)),
      "<div class=\"metrics\">",
      metric(icons.icon_reply, post, "replies"), metric(icons.icon_retweet, post, "retweets"), metric(icons.icon_like, post, "likes"), metric(icons.icon_bookmark, post, "bookmarks"),
      f"<span class=\"metric views\">{icons.icon_views}<span>{metric_number(post, "views")}</span></span></div>",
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
