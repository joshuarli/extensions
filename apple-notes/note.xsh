##! Convert Apple Notes HTML to Tansu Markdown.

use stdlib.html

type Style = {bold: Bool, italic: Bool, strike: Bool, code: Bool, href: Str?}
const PLAIN = Style(bold: false, italic: false, strike: false, code: false, href: null)
enum Tag { Heading(Str), Numbered, Bullets, Item, Table, Container, Bold, Italic, Strike, Mono, Link, Picture, Newline, OtherTag }

pure tag(node: html.Node) -> Tag {
  match node.name {
    "h1" => Heading("##")
    "h2" => Heading("###")
    "h3" => Heading("####")
    "h4" => Heading("#####")
    "h5" | "h6" => Heading("######")
    "ol" => Numbered
    "ul" => Bullets
    "li" => Item
    "table" => Table
    "div" | "p" | "blockquote" => Container
    "strong" | "b" => Bold
    "em" | "i" => Italic
    "strike" | "del" | "s" => Strike
    "tt" | "code" | "pre" => Mono
    "a" => Link
    "img" => Picture
    "br" => Newline
    else => OtherTag
  }
}

pure is_list(value: Tag) -> Bool { value == .Numbered or value == .Bullets }

type Note = {tree: html.Tree, embeds: Map[Str]}
enum Inline { Text(Str, Style), Image(Str), Break }
enum Kind { Blank, Line, Code, Other }
type Block = {kind: Kind, text: Str, markdown: Str}
const BLANK = Block(kind: .Blank, text: "", markdown: "")

## Distinct image addresses in document order for the picture importer.
export pure image_sources(tree: html.Tree) -> List[Str] {
  var seen: Set[Str] = set.empty()
  let sources: List[Str] = collect {
    for i in html.elements(tree, ["img"]) {
      if let source = html.attribute(tree.nodes[i], "src") {
        if source not in seen { seen = seen.add(source); yield source }
      }
    }
  }
  sources
}

pure styled(node: html.Node, inherited: Style) -> Style {
  var style = inherited
  match tag(node) {
    Bold => { style.bold = true }
    Italic => { style.italic = true }
    Strike => { style.strike = true }
    Mono => { style.code = true }
    Link => { style.href = html.attribute(node, "href") }
    else => ()
  }
  style
}

pure squash(value: Str) -> Str { rx"\s+".replace(value, with: " ").trim() }

pure fence(value: Str, minimum: Int) -> Result[Str, Error] {
  var length = minimum
  for run_ in rx"`+".find(value) {
    if run_.text.count_chars() >= length { length = run_.text.count_chars() + 1 }
  }
  "`".repeat(length)
}

## Escape inline Markdown punctuation for a literal title or label.
export pure escape(value: Str) -> Str {
  rx"[\\`*_\[\]<]".replace(value, with: "\\$0")
}

pure plain_text(value: Str) -> Str {
  var output = ""
  for token in rx"https?://[^\s<>]+|[^h]+|h".find(value) {
    output += if token.text.starts_with("http") { token.text } else { escape(token.text) }
  }
  output
}

pure format_text(source: Str, style: Style) -> Result[Str, Error] {
  let text = rx"\s+".replace(source, with: " ")
  let content = text.trim()
  return text when content == ""
  var markdown = ""
  if let href = style.href {
    if let Ok(url) = net.parse_url(href) {
      if url.scheme in ["https", "http"] {
        markdown = if content == href { f"<{url.href}>" } else { f"[{escape(content)}](<{url.href}>)" }
      }
    }
  }
  if markdown == "" and style.code {
    let ticks = fence(content, 1)?
    let pad = if content.starts_with("`") or content.ends_with("`") { " " } else { "" }
    markdown = ticks + pad + content + pad + ticks
  }
  if markdown == "" { markdown = plain_text(content) }
  if style.strike { markdown = f"~~{markdown}~~" }
  if style.italic { markdown = f"*{markdown}*" }
  if style.bold { markdown = f"**{markdown}**" }
  if text.starts_with(" ") { markdown = " " + markdown }
  if text.ends_with(" ") { markdown += " " }
  markdown
}

pure line(parts: List[Inline], standalone: Bool) -> Result[Block, Error] {
  var raw = ""
  var code = true
  var output = ""
  var run_ = ""
  var previous = PLAIN
  for part in parts {
    match part {
      Text(value, style) => {
        raw += value
        if !style.code and value.trim() != "" { code = false }
        if style != previous {
          output += format_text(run_, previous)?
          run_ = ""
          previous = style
        }
        run_ += value
      }
      Image(markdown) => {
        code = false
        output += format_text(run_, previous)? + markdown
        run_ = ""
      }
      Break => ()
    }
  }
  output += format_text(run_, previous)?
  var markdown = rx" {2,}".replace(output, with: " ").trim()
  return BLANK when markdown == ""
  return Block(kind: .Line, text: squash(raw), markdown:) unless standalone
  if code { return Block(kind: .Code, text: raw.replace("\u{a0}", with: " ").trim_end(), markdown:) }
  if rx"^(#{1,6}(\s|$)|-{2,}|=+$|~{3,})".matches(markdown) { markdown = "\\" + markdown }
  Block(kind: .Line, text: squash(raw), markdown:)
}

pure lines(parts: List[Inline], standalone: Bool) -> Result[List[Block], Error] {
  var current: List[Inline] = []
  var result: List[Block] = []
  for part in parts {
    if part == .Break {
      result += [line(current, standalone)?]
      current = []
    } else { current += [part] }
  }
  if !current.is_empty() { result += [line(current, standalone)?] }
  result
}

pure is_block(tree: html.Tree, index: Int) -> Bool {
  let node = tree.nodes[index]
  return false when node.kind != .Element
  for i in range(index, node.end) {
    match tag(tree.nodes[i]) {
      Heading(_) | Numbered | Bullets | Item | Table | Container => return true
      else => ()
    }
  }
  false
}

pure inline(note: Note, index: Int, style: Style, omit_lists: Bool) -> List[Inline] {
  let node = note.tree.nodes[index]
  return [Text(node.text, style)] when node.kind == .Text
  return [] when node.kind != .Element or (omit_lists and is_list(tag(node)))
  return [Break] when tag(node) == .Newline
  if tag(node) == .Picture {
    let address = html.attribute(node, "src") ?? ""
    return [Image(note.embeds.get(address) ?? "")]
  }
  children(note, index, styled(node, style), omit_lists)
}

pure children(note: Note, parent: Int, style: Style, omit_lists: Bool) -> List[Inline] {
  var parts: List[Inline] = []
  for i in note.tree.nodes[parent].children {
    continue when omit_lists and is_list(tag(note.tree.nodes[i]))
    let block = is_block(note.tree, i)
    if block and !parts.is_empty() and parts[-1] != .Break { parts += [Break] }
    parts += inline(note, i, style, omit_lists)
    if block { parts += [Break] }
  }
  parts
}

pure rendered_lines(note: Note, parent: Int, omit_lists: Bool) -> Result[List[Str], Error] {
  let blocks = lines(children(note, parent, PLAIN, omit_lists), false)?
  [block.markdown for block in blocks if block.markdown != ""]
}

pure indent(text: Str, width: Int) -> Result[Str, Error] {
  let prefix = " ".repeat(width)?
  [prefix + value for value in text.split("\n")].join("\n")
}

pure list_items(note: Note, parent: Int) -> Result[Str, Error] {
  let tree = note.tree
  let ordered = tag(tree.nodes[parent]) == .Numbered
  var number = 0
  var items = []
  for i in tree.nodes[parent].children {
    let node = tree.nodes[i]
    continue when node.kind != .Element
    if is_list(tag(node)) {
      let nested = list_items(note, i)?
      if nested != "" { items += [indent(nested, if ordered { 3 } else { 2 })?] }
      continue
    }
    var parts = rendered_lines(note, i, true)?
    for child in html.elements(tree, ["ol", "ul"], i) {
      var ancestor = tree.nodes[child].parent
      while ancestor != i and tag(tree.nodes[ancestor]) not in [Numbered, Bullets, Item] { ancestor = tree.nodes[ancestor].parent }
      if ancestor == i {
        let nested = list_items(note, child)?
        if nested != "" { parts += [nested] }
      }
    }
    continue when parts.is_empty()
    number += 1
    let marker = if ordered { f"{number}. " } else { "- " }
    let text = indent(parts.join("\n"), marker.count_chars())?
    items += [marker + rx"^\s+".replace(text, with: "")]
  }
  items.join("\n")
}

pure table(note: Note, parent: Int) -> Result[Str, Error] {
  var width = 0
  let rows = collect {
    for i in html.elements(note.tree, ["tr"], parent) {
      var row = [
        rendered_lines(note, child, false)?.join(" ").replace("|", with: "\\|")
        for child in note.tree.nodes[i].children
        if note.tree.nodes[child].kind == .Element
      ]
      if row.len() > width { width = row.len() }
      yield row
    }
  }
  return "" when width == 0
  var result = []
  for row in rows {
    let cells = [if i < row.len() { row[i] } else { "" } for i in range(width)]
    result += ["| " + cells.join(" | ") + " |"]
    if result.len() == 1 { result += ["|" + " --- |".repeat(width)?] }
  }
  result.join("\n")
}

pure flush(parts: List[Inline]) -> Result[List[Block], Error] {
  for part in parts {
    if let Text(value, _) = part {
      continue when value.trim() == ""
    }
    return lines(parts, true)?
  }
  []
}

pure read_blocks(note: Note, parent: Int, style: Style) -> Result[List[Block], Error] {
  var parts: List[Inline] = []
  let result: List[Block] = collect {
    for i in note.tree.nodes[parent].children {
      guard is_block(note.tree, i) else {
        parts += inline(note, i, style, false)
        continue
      }
      yield @flush(parts)?
      parts = []
      let node = note.tree.nodes[i]
      if let Heading(prefix) = tag(node) {
        let title = rendered_lines(note, i, false)?.join(" ")
        let text = squash(html.text(note.tree, i))
        yield if title == "" { BLANK } else { Block(kind: .Other, text:, markdown: prefix + " " + title) }
      } else if is_list(tag(node)) or tag(node) == .Table {
        let markdown = if tag(node) == .Table { table(note, i)? } else { list_items(note, i)? }
        yield Block(kind: .Other, text: "", markdown:) when markdown != ""
      } else {
        let nested = read_blocks(note, i, styled(node, style))?
        yield @if nested.is_empty() { [BLANK] } else { nested }
      }
    }
  }
  result + flush(parts)?
}

## Omit a repeated opening title and join adjacent monospaced lines into one code fence.
export pure note_markdown(tree: html.Tree, title: Str, embeds: Map[Str]) -> Result[Str, Error] {
  let all = read_blocks(Note(tree:, embeds:), 0, PLAIN)?
  var markdown = ""
  var first = true
  var previous: Kind = .Blank
  var i = 0
  while i < all.len() {
    let block = all[i]
    i += 1
    if block.kind == .Blank { previous = .Blank; continue }
    if first {
      first = false
      continue when block.text == squash(title)
    }
    var text = block.markdown
    if block.kind == .Code {
      text = block.text
      while i < all.len() {
        var j = i
        while j < all.len() and all[j].kind == .Blank { j += 1 }
        break when j == all.len() or all[j].kind != .Code
        text += "\n".repeat(j - i + 1)? + all[j].text
        i = j + 1
      }
      let ticks = fence(text, 3)?
      text = ticks + "\n" + text + "\n" + ticks
    }
    if markdown != "" { markdown += if block.kind == .Line and previous == .Line { "\n" } else { "\n\n" } }
    markdown += text
    previous = block.kind
  }
  markdown
}
