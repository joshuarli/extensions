##! Standalone Hacker News pages and their JSON payload.

use stdlib.html
use thread

pure escape(value: Str) -> Str { html.escape(value).replace("'", with: "&#39;") }

pure text(value: Str) -> Str {
  rx"(?i)&amp;((?:#[0-9]+|#x[0-9a-f]+|[a-z][a-z0-9]+);)".replace(escape(value), with: "&$1")
}

pure safe_url(value: Str) -> Str? {
  let url = net.parse_url(value) ?? { |_| return null }
  if url.scheme not in ["https", "http"] or url.username != "" or url.password != "" { return null }
  escape(url.href)
}

pure close_tags(stack: List[Str], tag: Str) -> Int {
  var i = stack.len()
  while i > 0 {
    i -= 1
    return i when stack[i] == tag
  }
  stack.len()
}

## Rebuild the HN formatting vocabulary, closing each item's tags independently.
export pure body(value: Str) -> Str {
  var output = []
  var stack = []
  for match_ in rx"<[^>]*>|[^<]+|<".find(value) {
    let token = match_.text
    if rx"(?i)^<br\s*/?>$".matches(token) { output += ["<br>"]; continue }
    let simple = rx"(?i)^<(/?)(p|i|em|b|strong|pre|code|blockquote)>$".captures(token)
    var tag = ""
    var opening = ""
    var close = ""
    if !simple.is_empty() {
      tag = simple[2].lower()
      if simple[1] == "/" { close = tag } else {
        opening = f"<{tag}>"
        if tag in ["p", "pre", "blockquote"] { close = "p" }
      }
    } else if token.lower() == "</a>" { close = "a" } else {
      let link = rx"""(?i)^<a\s+href=(?:"([^"]*)"|'([^']*)')(?:\s+rel=(?:"[a-z\s-]*"|'[a-z\s-]*'))?\s*>$""".captures(token)
      if !link.is_empty() {
        let url = safe_url(html.decode(link[1] + link[2]))
        if url != null {
          tag = "a"
          close = "a"
          opening = f"<a href=\"{url?}\" rel=\"noreferrer\">"
        }
      }
      if opening == "" { output += [text(token)]; continue }
    }
    if close != "" {
      let keep = close_tags(stack, close)
      while stack.len() > keep {
        output += [f"</{stack[-1]}>"]
        stack = stack[..-1]
      }
    }
    if opening != "" and stack.len() < 64 {
      stack += [tag]
      output += [opening]
    }
  }
  while !stack.is_empty() {
    output += [f"</{stack[-1]}>"]
    stack = stack[..-1]
  }
  output.join("")
}

pure record(item: thread.Item) -> Map[Any] {
  var fields: Map[Any] = {id: item.id}
  if item.kind != null { fields["type"] = item.kind }
  if item.parent != null { fields["parent"] = item.parent }
  if item.poll != null { fields["poll"] = item.poll }
  let display = item.fields
  if display.has_kids { fields["kids"] = item.kids }
  if display.has_parts { fields["parts"] = item.parts }
  if display.has_deleted { fields["deleted"] = item.deleted }
  if display.has_dead { fields["dead"] = item.dead }
  if display.by != null { fields["by"] = display.by }
  if display.title != null { fields["title"] = display.title }
  if display.text != null { fields["text"] = display.text }
  if display.url != null { fields["url"] = display.url }
  if display.time != null { fields["time"] = display.time }
  if display.score != null { fields["score"] = display.score }
  if display.descendants != null { fields["descendants"] = display.descendants }
  fields
}

## UTC archive timestamp with millisecond precision.
export proc timestamp(ms: Int) -> Result[Str, Error] {
  let fraction = f"{1000 + ms % 1000}"[1..]
  time.format_ms(ms, "%Y-%m-%dT%H:%M:%S", utc: true)? + f".{fraction}Z"
}

proc metadata(item: thread.Item) -> Result[Str, Error] {
  let author = escape(item.fields.by ?? "[unknown]")
  var line = f"<small>{author}"
  if let seconds = item.fields.time {
    if seconds >= -8640000000000 and seconds <= 8640000000000 {
      if let Ok(date) = timestamp(seconds * 1000) { line += f" · <time>{date}</time>" }
    }
  }
  line += f" · <a href=\"https://news.ycombinator.com/item?id={item.id}\">#{item.id}</a>"
  if let score = item.fields.score {
    let label = if item.kind == .PollOption { "votes" } else { "points" }
    line += f" · {score} {label}"
  }
  if item.dead { line += " · [dead]" }
  if item.deleted { line += " · [deleted]" }
  line + "</small>"
}

type Entry = {id: Int, parent: Int, depth: Int}

## Render an archive with one canonical set of records for both formats.
export proc render_thread(data: thread.Thread, captured: Str, as_json: Bool) -> Result[Str, Error] {
  let payload = {format: "hackernews-thread", version: 1, requestedId: data.requested_id, rootId: data.root_id, capturedAt: captured, items: [record(item) for item in data.items]}
  let encoded = json.encode(payload, pretty: as_json, ensure_ascii: false, field_order: ["format", "version", "requestedId", "rootId", "capturedAt", "items"])?
  return encoded + "\n" when as_json
  var items: Map[thread.Item] = {}
  var count = 0
  for item in data.items { items[f"{item.id}"] = item; count += item.kids.len() }
  let root = items[f"{data.root_id}"]
  let title = text(root.fields.title ?? f"HN thread {root.id}")
  let link = safe_url(root.fields.url ?? "")
  let source = if link == null { "" } else { f"<p><a href=\"{link?}\" rel=\"noreferrer\">{link?}</a></p>" }
  let reported = if let count_ = root.fields.descendants { f" (HN reported {count_})" } else { "" }
  var output = [
    """<!doctype html><html lang="en"><head><meta charset="utf-8">""",
    """<meta name="viewport" content="width=device-width,initial-scale=1">""",
    """<meta name="referrer" content="no-referrer">""",
    """<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">""",
    f"<title>{title}</title>",
    "<style>body{font:16px/1.5 system-ui,sans-serif;max-width:76rem;margin:2rem auto;padding:0 1rem;background:#f6f6ef;color:#222}h1{line-height:1.2;overflow-wrap:anywhere}small{color:#555}a{color:#754100;overflow-wrap:anywhere}pre{white-space:pre-wrap;overflow-wrap:anywhere}article{border-top:1px solid #d9d9cf;padding:.8rem 0;padding-left:min(var(--indent,0rem),25vw)}.text{overflow-wrap:anywhere;white-space:pre-wrap}p{margin:.6em 0}header{margin-bottom:1.5rem}:target{outline:2px solid #c87a38;outline-offset:3px}</style></head><body>",
    f"<header id=\"item-{root.id}\"><h1>{title}</h1>{metadata(root)?}{source}",
    f"<p>Captured {escape(captured)} · {count} comment records{reported} · <a href=\"#item-{data.requested_id}\">Requested item</a></p>",
    f"<div class=\"text\">{body(root.fields.text ?? "")}</div></header>",
  ]
  var stack: List[Entry] = []
  let children = root.parts + root.kids
  for i in range(children.len()) { stack += [Entry(id: children[children.len() - 1 - i], parent: root.id, depth: 0)] }
  while !stack.is_empty() {
    let entry = stack[-1]
    stack = stack[..-1]
    let item = items[f"{entry.id}"]
    let indent = if entry.depth > 12 { 12 } else { entry.depth }
    let label = if item.kind == .PollOption { " · Poll option" } else { "" }
    output += [f"<article id=\"item-{item.id}\" style=\"--indent:{indent}rem\">{metadata(item)?}{label} · <small><a href=\"#item-{entry.parent}\">Parent</a></small><div class=\"text\">{body(item.fields.text ?? "")}</div></article>"]
    for i in range(item.kids.len()) { stack += [Entry(id: item.kids[item.kids.len() - 1 - i], parent: item.id, depth: entry.depth + 1)] }
  }
  let safe = encoded.replace("<", with: "\\u003c").replace(">", with: "\\u003e").replace("&", with: "\\u0026")
  let block = compression.compress(bytes.from_text(safe), .Deflate)?.base64()
  output += [f"<script type=\"application/json\" id=\"hn-archive\" data-encoding=\"deflate-base64\">{block}</script></body></html>\n"]
  output.join("\n")
}
