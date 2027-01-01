##! Render a whole profile as one HTML file that holds its pictures.

use control
use html
use model
use output
use store

type Assets = {thread_css: List[Str], profile_css: List[Str], image_loader: List[Str], blank_image: Str}
type Node = {id: Str, own: Bool, parent: Str, repost: Bool, posted: Int, published: Int, who: Str}
type Entry = {post: Any, visible_from: Int, reply_handle: Str}
type Conversation = {ids: List[Str], latest: Int, year: Int}
type Picture = {index: Int, url: Str, saved: Path?}
type Loaded = {html: Str, found: Bool}

## How many pictures the file holds and how many could not be saved.
export type Tally = {pictures: Int, missing: Int}

const IMAGES_IN_FLIGHT = 8
const FETCH_ATTEMPTS = 2
const FIRST_SNOWFLAKE = 30000000000
const SNOWFLAKE_EPOCH = 1288834974657
const TYPES: Map[Str] = {gif: "image/gif", jpg: "image/jpeg", png: "image/png", webp: "image/webp"}

pure or_else(first: Str, second: Str) -> Str { if first == "" { second } else { first } }

pure handle_of(post: Any) -> Str { html.field(post, ["author", "screen_name"]) }

pure author_name(post: Any) -> Str { or_else(html.field(post, ["author", "name"]).trim(), or_else(handle_of(post), "Unknown author")) }

pure link(href: Str, label: Str, class = "") -> Str {
  return label if !rx"^(?i:https?)://".matches(href)
  let named = if class == "" { "" } else { f" class=\"{class}\"" }
  f"<a{named} href=\"{html.escape(href)}\" rel=\"noreferrer\">{label}</a>"
}

pure post_url(post: Any) -> Str {
  f"https://x.com/{or_else(handle_of(post), "i/web")}/status/{or_else(html.field(post, ["repost_of"]), html.field(post, ["tweet_id"]))}"
}

pure expanded(post: Any, short: Str) -> Str {
  for item in model.items(post, ["entities", "urls"]) { return html.field(item, ["expanded_url"]) if html.field(item, ["url"]) == short }
  ""
}

# X marks the handles a reply starts with as outside its visible text.
pure without_mentions(text: Str, visible_from: Int) -> Str {
  var rest = text
  var left = visible_from
  while left > 0 {
    let mention = rx"^@\w+\s*".find(rest)
    break when mention.is_empty()
    left -= mention[0].text.count_chars()
    rest = rest.byte_slice(mention[0].end, rest.byte_len() - mention[0].end)
  }
  rest
}

pure without_attachment(text: Str, post: Any) -> Str {
  let trailing = rx"\s*(https://t\.co/\w+)\s*$"
  let found = trailing.captures(text)
  return text if found.len() < 2
  let quoted = html.field(post, ["quoted_tweet", "tweet_id"])
  let is_card = html.field(post, ["card", "title"]) != "" and html.field(post, ["card", "url"]) == found[1]
  let is_quote = quoted != "" and f"/status/{quoted}" in expanded(post, found[1])
  if is_card or is_quote { trailing.replace(text, with: "") } else { text }
}

pure with_mentions(text: Str, names: Map[Bool]) -> Str {
  var before = ""
  let out = collect {
    for piece in html.pieces(text, rx"@\w+") {
      let name = piece.text[1..]
      if piece.hit and name.lower() in names and !rx"\w$".matches(before) {
        yield link(f"https://x.com/{name}", html.escape(piece.text), "mention")
      } else { yield html.escape(piece.text) }
      before = piece.text
    }
  }
  out.join("")
}

pure text_html(entry: Entry) -> Str {
  let post = entry.post
  let links = {[html.field(item, ["url"])]: item for item in model.items(post, ["entities", "urls"])}
  let names = {[html.field(item, ["screen_name"]).lower()]: true for item in model.items(post, ["entities", "mentions"])}
  let has_media = ! model.items(post, ["media"]).is_empty()
  let visible = without_mentions(html.field(post, ["full_text"]), entry.visible_from) |> without_attachment(_, post)
  let plain = visible.replace("&lt;", with: "<").replace("&gt;", with: ">").replace("&amp;", with: "&")
  let out = collect {
    for piece in html.pieces(plain, rx"https://t\.co/\w+") {
      if !piece.hit {
        yield with_mentions(piece.text, names)
      } else if piece.text in links {
        let item = links[piece.text]
        let href = or_else(html.field(item, ["expanded_url"]), piece.text)
        yield link(href, html.escape(or_else(html.field(item, ["display_url"]), href)))
      } else if !has_media { yield link(piece.text, html.escape(piece.text)) }
    }
  }
  let shown = out.join("").trim()
  if shown == "" { "" } else { f"<div class=\"text\">{shown}</div>" }
}

pure image(blank: Str, images: Map[Int], url: Str) -> Str { f"src=\"{blank}\" data-image=\"{images.get(url) ?? 0}\"" }

pure media_html(post: Any, blank: Str, images: Map[Int]) -> Str {
  let figures = collect {
    for item in model.items(post, ["media"]) {
      let url = html.field(item, ["url"])
      continue when url == ""
      let width = model.count(item, ["width"]) ?? 0
      let height = model.count(item, ["height"]) ?? 0
      let size = if width > 0 and height > 0 {
        f" width=\"{width}\" style=\"aspect-ratio:{width}/{height}\""
      } else {
        ""
      }
      let shown = f"<img {image(blank, images, url)} alt=\"{html.escape(html.field(item, ["alt_text"]))}\"{size}>"
      let videos = [html.field(variant, ["url"]) for variant in model.items(item, ["variants"])] |> where . != ""
      let caption = if videos.is_empty() { "" } else { f"<figcaption>{link(videos[0], "Watch video")}</figcaption>" }
      yield f"<figure>{shown}{caption}</figure>"
    }
  }
  if figures.is_empty() { "" } else { f"<div class=\"{if figures.len() > 1 { "media grid" } else { "media" }}\">{figures.join("")}</div>" }
}

pure card_html(post: Any) -> Str {
  let title = html.field(post, ["card", "title"])
  let url = html.field(post, ["card", "url"])
  return "" if title == "" or url == ""
  let href = expanded(post, url) |> or_else(_, url)
  let found = rx"^(?i:https?)://(?:www\.)?([^/?#:]+)".captures(href)
  let host = if found.len() > 1 { found[1].lower() } else { "" }
  let description = html.field(post, ["card", "description"])
  link(href, [
    f"<strong>{html.escape(title)}</strong>",
    if description == "" { "" } else { f"<span>{html.escape(description)}</span>" },
    if host == "" { "" } else { f"<small>{html.escape(host)}</small>" },
  ].join(""), "card")
}

pure byline(post: Any) -> Str {
  let handle = handle_of(post)
  f"<span class=\"name\">{html.escape(author_name(post))}</span>{if handle == "" { "" } else { link(f"https://x.com/{handle}", f"@{html.escape(handle)}", "handle") }}"
}

proc time_html(post: Any, with_day: Bool) -> Result[Str, Error] {
  let ms = html.epoch(model.text(post, ["created_at"]))
  return post_url(post) |> link(_, "View post", "time") when ms == null
  let label = time.format_ms(ms, if with_day { "%b %-d, %Y, %H:%M" } else { "%H:%M" })?
  post_url(post) |> link(_, f"<time datetime=\"{control.iso(ms)?}\">{label}</time>", "time")
}

proc content(entry: Entry, blank: Str, images: Map[Int]) -> Result[Str, Error] {
  let post = entry.post
  var out = [text_html(entry), media_html(post, blank, images), card_html(post)]
  let quoted = json.get(post, ["quoted_tweet"], null)
  if quoted != null {
    if html.field(quoted, ["status"]) == "available" {
      let inner = content(Entry(post: quoted, visible_from: 0, reply_handle: ""), blank, images)?
      out += [f"<blockquote><header>{byline(quoted)}{time_html(quoted, true)?}</header>{inner}</blockquote>"]
    } else { out += ["<blockquote class=\"unavailable\">The quoted post is unavailable.</blockquote>"] }
  }
  out.join("")
}

pure face(post: Any) -> Str { rx"_normal(\.[A-Za-z0-9]+)$".replace(html.field(post, ["author", "profile_image_url"]), with: "_x96$1") }

pure content_pictures(post: Any) -> List[Str] {
  let own = [html.field(item, ["url"]) for item in model.items(post, ["media"])]
  let quoted = json.get(post, ["quoted_tweet"], null)
  own + (if html.field(quoted, ["status"]) == "available" { content_pictures(quoted) } else { [] })
}

pure reply_context(entry: Entry, previous: Str, nodes: Map[Node]) -> Str {
  let post = entry.post
  let parent = html.field(post, ["in_reply_to_tweet_id"])
  return "" if parent == "" or parent == previous
  if parent in nodes { return f"<a class=\"context\" href=\"#post-{parent}\">Replying to {html.escape(nodes[parent].who)}</a>" }
  let user = html.field(post, ["in_reply_to_user_id"])
  var handle = entry.reply_handle
  if handle == "" {
    for item in model.items(post, ["entities", "mentions"]) {
      if html.field(item, ["user_id"]) == user {
        handle = html.field(item, ["screen_name"])
        break
      }
    }
  }
  link(f"https://x.com/i/status/{parent}", if handle == "" { "Replying to a post" } else { f"Replying to @{html.escape(handle)}" }, "context")
}

proc short_date(ms: Int, year: Int) -> Result[Str, Error] {
  let same = time.format_ms(ms, "%Y")? == f"{year}"
  time.format_ms(ms, if same { "%b %-d" } else { "%b %-d, %Y" })?
}

proc gutter(post: Any, previous: Int, year: Int) -> Result[Str, Error] {
  let ms = html.epoch(model.text(post, ["created_at"]))
  return time_html(post, false)? when ms == null
  let day = short_date(ms, year)?
  return time_html(post, false)? when previous > 0 and short_date(previous, year)? == day
  let full = time.format_ms(ms, "%B %-d, %Y at %-I:%M %p")?
  post_url(post) |> link(_, f"<time datetime=\"{control.iso(ms)?}\" title=\"{full}\">{day}</time>", "time")
}

const LIGHT = """
  SELECT id, own, COALESCE(json_extract(json, '$.in_reply_to_tweet_id'), '') AS parent, json_extract(json, '$.repost_of') IS NOT NULL AS repost,
    COALESCE(json_extract(json, '$.created_at'), '') AS created_at, COALESCE(json_extract(json, '$.author.screen_name'), '') AS handle, COALESCE(json_extract(json, '$.author.name'), '') AS name, n
  FROM view WHERE json_extract(json, '$.status') = 'available' AND own = ? AND n > ? ORDER BY n LIMIT 20000"""

proc read_nodes(archive: store.Store) -> Result[Map[Node], Error] {
  var out: Map[Node] = {}
  for own in [false, true] {
    var last = 0
    while true {
      let rows = archive.db.query(LIGHT, [own, last])?.rows
      break when rows.is_empty()
      for row in rows {
        let id = row[0].require(Str)?
        let repost = row[3] == 1
        let posted = html.epoch(row[4].require(Str)?) ?? 0
        let number = id.parse_int() ?? 0
        let published = if repost and number > FIRST_SNOWFLAKE { number / 4194304 + SNOWFLAKE_EPOCH } else { posted }
        let handle = row[5].require(Str)?
        let who = if handle == "" { or_else(row[6].require(Str)?.trim(), "Unknown author") } else { f"@{handle}" }
        out[id] = Node(id:, own:, parent: if repost { "" } else { row[2].require()? }, repost:, posted:, published:, who:)
        last = row[7].require(Int)?
      }
    }
  }
  out
}

proc converse(nodes: Map[Node]) -> Result[List[Conversation], Error] {
  var replies: Map[List[Str]] = {}
  let roots = collect {
    for {key: id, value: node} in nodes {
      if node.parent in nodes { replies[node.parent] = [@replies.get(node.parent) ?? [], id] } else { yield id }
    }
  }
  var out: List[Conversation] = []
  for root in roots {
    var latest = -1
    var waiting = [root]
    let ids = collect {
      while ! waiting.is_empty() {
        let id = waiting[-1]
        waiting = waiting[..waiting.len() - 1]
        yield id
        if nodes[id].own and nodes[id].published > latest { latest = nodes[id].published }
        if id in replies { waiting += replies[id] |> sort-by(desc: true) { nodes[.].published } }
      }
    }
    if latest >= 0 { out += [Conversation(ids:, latest:, year: time.format_ms(latest, "%Y")?.parse_int()?)] }
  }
  out |> sort-by(desc: true) .latest
}

proc read_entries(archive: store.Store, ids: List[Str]) -> Result[Map[Entry], Error] {
  let sql = """
    WITH wanted AS (
      SELECT v.id, v.json, COALESCE(p.raw_tweet, c.raw_tweet) AS raw FROM view v
      LEFT JOIN posts p ON v.own = 1 AND p.target_user_id = ?1 AND p.tweet_id = v.id
      LEFT JOIN context_posts c ON v.own = 0 AND c.target_user_id = ?1 AND c.tweet_id = v.id
      WHERE v.id IN (SELECT value FROM json_each(?2))
    )
    SELECT id, json, raw FROM wanted"""
  var out: Map[Entry] = {}
  for row in archive.db.query(sql, [archive.user, json.encode(ids)?])?.rows {
    let post = json.decode(row[1].require()?)?.require(Map[Any])?
    var visible_from = 0
    var reply_handle = ""
    let packed = row[2].require(Str?)?
    if packed != null {
      let raw = model.unpack_raw(packed)?
      if raw != null {
        let decoded = json.decode(raw)?
        if model.text(decoded, [["tweet", "legacy", "full_text"], ["legacy", "full_text"], ["tweet", "details", "full_text"], ["details", "full_text"]]) == model.text(post, ["full_text"]) {
          let range = model.first(decoded, [["tweet", "legacy", "display_text_range"], ["legacy", "display_text_range"], ["tweet", "details", "display_text_range"], ["details", "display_text_range"]])
          let list = range.require(List[Any])?
          let first_value = list[0]
          match first_value.require(Int) {
            Ok(n) => visible_from = n
            Err(_) => visible_from = 0
          }
        }
        reply_handle = model.text(decoded, [["tweet", "legacy", "in_reply_to_screen_name"], ["legacy", "in_reply_to_screen_name"], ["tweet", "details", "in_reply_to_screen_name"], ["details", "in_reply_to_screen_name"]]) ?? ""
      }
    }
    out[row[0].require(Str)?] = Entry(post:, visible_from:, reply_handle:)
  }
  out
}

proc article(entry: Entry, node: Node, previous: Node?, year: Int, blank: Str, images: Map[Int], nodes: Map[Node]) -> Result[Str, Error] {
  let body = reply_context(entry, if previous == null { "" } else { previous.id }, nodes) + content(entry, blank, images)?
  if node.own and !node.repost {
    return f"<article class=\"post own\" id=\"post-{node.id}\">{gutter(entry.post, if previous == null { 0 } else { previous.posted }, year)?}<div class=\"content\">{body}</div></article>"
  }
  let picture = face(entry.post)
  let avatar = if picture == "" { f"<span class=\"avatar\" aria-hidden=\"true\">{html.escape(author_name(entry.post)[..1])}</span>" } else { f"<img class=\"avatar\" {image(blank, images, picture)} alt=\"\">" }
  let repost = if node.repost { f"<span class=\"context\">Reposted {short_date(node.published, year)?}</span>" } else { "" }
  f"<article class=\"post\" id=\"post-{node.id}\">{avatar}<header>{byline(entry.post)}{time_html(entry.post, true)?}</header><div class=\"content\">{repost}{body}</div></article>"
}

pure plural(count: Int) -> Str { f"{html.number(count)} {if count == 1 { "post" } else { "posts" }}" }

proc header(meta: Map[Any], nodes: Map[Node], years: List[Int], blank: Str) -> Result[Str, Error] {
  let profile = json.get(meta, ["profile"], null)
  let handle = html.field(profile, ["screen_name"])
  let name = or_else(html.field(profile, ["name"]).trim(), or_else(handle, "X profile"))
  let own = nodes.values() |> where .own
  let dates = [node.published for node in own if node.published > 0] |> sort
  var span = ""
  if ! dates.is_empty() {
    let first = time.format_ms(dates[0], "%B %Y")?
    let last = time.format_ms(dates[-1], "%B %Y")?
    span = if first == last { f" from {first}" } else { f" from {first} to {last}" }
  }
  let absent = (model.count(profile, ["posts_count"]) ?? 0) - own.len()
  let gap = if absent > 0 { f" X counts {plural(own.len() + absent)} on this account, so {if absent == 1 { "1 is" } else { f"{html.number(absent)} are" }} not in this file." } else { "" }
  let stopped = if html.field(meta, ["collection", "posts"]) == "partial" { " The download was stopped before the end." } else { "" }
  let picture = if html.field(profile, ["profile_image_url"]) == "" { f"<span class=\"avatar\" aria-hidden=\"true\">{html.escape(name[..1])}</span>" } else { f"<img class=\"avatar\" src=\"{blank}\" data-image=\"0\" alt=\"\">" }
  let description = html.field(profile, ["description"])
  let anchors = [f"<a href=\"#year-{year}\">{year}</a>" for year in years].join("")
  f"""<header class="profile">{picture}<div>
<h1>{html.escape(name)}</h1>
{if handle == "" { "" } else { link(f"https://x.com/{handle}", f"@{html.escape(handle)}", "handle") }}
{if description == "" { "" } else { f"<p>{html.escape(description)}</p>" }}
<p class="facts">{plural(own.len())}{span}, saved {time.format_ms(time.now(), "%B %-d, %Y")?}.{stopped}{gap}</p>
{if years.len() > 1 { f"<nav aria-label=\"Years\">{anchors}</nav>" } else { "" }}
</div></header>"""
}

type File = {type_: Str, data: Bytes}

proc download(url: Str) -> Result[File?, Error] {
  return null if !rx"^https://[a-z0-9-]+\.twimg\.com/".matches(url)
  for _ in range(FETCH_ATTEMPTS) {
    if let Ok(response) = net.request({method: "GET", url: rx"([?&]name=)orig$".replace(url, with: "$1medium"), timeout: 10s, max_body_bytes: 5000000, fail_status: true}) {
      for entry in response.headers {
        let type_ = entry.value.split(";")[0].trim().lower()
        if entry.name.lower() == "content-type" and type_.starts_with("image/") { return File(type_:, data: response.body) }
      }
    }
  }
  null
}

proc load(picture: Picture, offline: Bool) -> Result[Loaded, Error] {
  var found = if offline { null } else { download(picture.url)? }
  if found == null and picture.saved != null {
    let saved = picture.saved
    let type_ = TYPES.get(saved.ext()) ?? ""
    if type_ != "" and saved.exists() { found = File(type_:, data: saved.read_bytes()?) }
  }
  return Loaded("", false) if found == null
  Loaded(f"<script type=\"text/plain\" id=\"image-{picture.index}\" data-type=\"{html.escape(found.type_)}\">{found.data.base64()}</script>\n", true)
}

proc saved_pictures(archive: store.Store) -> Result[Map[Path], Error] {
  var out: Map[Path] = {job.url: archive.dir / "media" / job.filename for job in output.jobs(archive)?}
  out
}

proc fill(run_: control.Run, archive: store.Store, sink: output.Sink, meta: Map[Any], offline: Bool) -> Result[Tally, Error] {
  let assets = json.read((module.path() ?? p"page.xsh").parent() / "../x-archive-core/src/page-assets.json")?.require(Assets)?
  let nodes = read_nodes(archive)?
  let conversations = converse(nodes)?
  let years = [item.year for item in conversations] |> unique-by .
  let profile = json.get(meta, ["profile"], null)
  let handle = html.field(profile, ["screen_name"])
  let title = if handle == "" { "X profile" } else { f"{or_else(html.field(profile, ["name"]).trim(), handle)} (@{handle}) on X" }
  let blank = assets.blank_image
  var images: Map[Int] = {}
  let portrait = rx"_normal(\.[A-Za-z0-9]+)$".replace(html.field(profile, ["profile_image_url"]), with: "_400x400$1")
  if portrait != "" { images[portrait] = 0 }
  output.append(sink, f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>{html.escape(title)}</title>
<style>{assets.thread_css.join("\n")}{assets.profile_css.join("\n")}</style>
</head>
<body>
{header(meta, nodes, years, blank)?}
<main class="thread">
""")
  var shown = 0
  var chunk = []
  for conversation in conversations {
    if conversation.year != shown { chunk += [f"<h2 class=\"year\" id=\"year-{conversation.year}\">{conversation.year}</h2>\n"] }
    shown = conversation.year
    let entries = read_entries(archive, conversation.ids)?
    var previous: Node? = null
    chunk += ["<section class=\"conversation\">"]
    for id in conversation.ids {
      let entry = entries[id]
      let node = nodes[id]
      let avatar = if node.own and !node.repost { [] } else { [face(entry.post)] }
      for url in content_pictures(entry.post) + avatar {
        if url != "" and url not in images { images[url] = images.len() }
      }
      chunk += [article(entry, node, previous, conversation.year, blank, images, nodes)?]
      previous = node
    }
    chunk += ["</section>\n"]
    if chunk.len() > 2000 {
      output.append(sink, chunk.join(""))
      chunk = []
    }
  }
  output.append(sink, chunk.join("") + "</main>\n")
  let saved = saved_pictures(archive)?
  let pictures = [Picture(index:, url:, saved: saved.get(url) ?? null) for {key: url, value: index} in images] |> sort-by .index
  var tally = Tally(pictures: 0, missing: 0)
  var next = 0
  while next < pictures.len() {
    let end = if next + IMAGES_IN_FLIGHT < pictures.len() { next + IMAGES_IN_FLIGHT } else { pictures.len() }
    let still = offline or control.check(run_) is Err(_)
    let loaded = pictures[next..end] |> par-map(jobs: IMAGES_IN_FLIGHT) { |picture| load(picture, still)? } |> collect()
    for item in loaded {
      if item.found { tally.pictures += 1 } else { tally.missing += 1 }
      output.append(sink, item.html)
    }
    next = end
    control.progress(run_, "pictures", next, pictures.len(), "")
  }
  output.append(sink, f"<script>{assets.image_loader.join("\n")}</script>\n</body>\n</html>\n")
  tally
}

## Write the page from the view. Offline, it holds only pictures that are on disk.
export proc write(run_: control.Run, archive: store.Store, filename: Str, meta: Map[Any], offline: Bool) -> Result[Tally, Error] {
  let sink = output.create(archive.dir / filename)?
  let written = fill(run_, archive, sink, meta, offline)
  output.publish(sink, if let Err(e) = written { Err(e) } else { Ok(()) })
  written
}
