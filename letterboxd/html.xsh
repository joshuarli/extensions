##! A small HTML DOM parser and selectors matching linkedom for the Letterboxd pages.

## One element attribute in source order.
export type Attr = {name: Str, value: Str}
## A document node.
export enum Node { Text(Str), Element(Str, List[Attr], List[Node]) }

type ParsedNodes = {nodes: List[Node], pos: Int, closed: Str?, implied_tag: Str?}
type ParsedElement = {node: Node, pos: Int, closed: Str?, implied_tag: Str?}
type OpenTag = {name: Str, attrs: List[Attr], self_closing: Bool, end: Int}
type CloseTag = {name: Str, end: Int}
type SpecialClose = {start: Int, end: Int}

const VOID_TAGS = ["area", "base", "basefont", "br", "col", "command", "embed", "frame", "hr", "img", "input", "isindex", "keygen", "link", "meta", "param", "source", "track", "wbr"]
const SPECIAL_TAGS = ["script", "style", "title", "textarea", "xmp"]
const FOREIGN_TAGS = ["math", "svg"]
const INTEGRATION_TAGS = ["mi", "mo", "mn", "ms", "mtext", "annotation-xml", "foreignobject", "desc", "title"]
const EMPTY_ATTRIBUTES = ["allowfullscreen", "allowpaymentrequest", "async", "autofocus", "autoplay", "checked", "class", "contenteditable", "controls", "default", "defer", "disabled", "draggable", "formnovalidate", "hidden", "id", "ismap", "itemscope", "loop", "multiple", "muted", "nomodule", "novalidate", "open", "playsinline", "readonly", "required", "reversed", "selected", "style", "truespeed"]
const SERIALIZE_VOID = ["area", "base", "br", "col", "embed", "hr", "img", "input", "keygen", "link", "menuitem", "meta", "param", "source", "track", "wbr"]
const BLOCK_TAGS = ["p", "div", "blockquote", "li", "ul", "ol"]
const ENTITIES: Map[Int] = {
  amp: 38, lt: 60, gt: 62, quot: 34, apos: 39, nbsp: 160,
  lrm: 8206, rlm: 8207, bull: 8226, hellip: 8230, mdash: 8212, ndash: 8211,
  times: 215, copy: 169, reg: 174, trade: 8482, lsquo: 8216, rsquo: 8217,
  ldquo: 8220, rdquo: 8221, laquo: 171, raquo: 187, deg: 176, middot: 183,
  eacute: 233, egrave: 232, agrave: 224, ccedil: 231, uuml: 252, ouml: 246,
  auml: 228, szlig: 223, ntilde: 241, iacute: 237, oacute: 243, uacute: 250,
  cent: 162, pound: 163, euro: 8364, yen: 165, sect: 167, para: 182,
  frac12: 189, frac14: 188, frac34: 190, sup1: 185, sup2: 178, sup3: 179,
  micro: 181, plusmn: 177, divide: 247, iexcl: 161, iquest: 191,
}
const SCRIPT_CLOSE = rx"(?i)</script[\s>]"
const STYLE_CLOSE = rx"(?i)</style[\s>]"
const TITLE_CLOSE = rx"(?i)</title[\s>]"
const TEXTAREA_CLOSE = rx"(?i)</textarea[\s>]"
const XMP_CLOSE = rx"(?i)</xmp[\s>]"

pure is_space(value: Int) -> Bool { value in [32, 9, 10, 11, 12, 13] }

pure nbsp_char() -> Str {
  match bytes.from_ints([194, 160]) {
    Ok(raw) => raw.utf8() ?? " "
    Err(_) => " "
  }
}

pure utf8_char(codepoint: Int) -> Str {
  var values: List[Int] = []
  if codepoint < 0 or codepoint > 1114111 { return "" }
  if codepoint < 128 {
    values = [codepoint]
  } else if codepoint < 2048 {
    values = [192 + codepoint / 64, 128 + codepoint % 64]
  } else if codepoint < 65536 {
    values = [224 + codepoint / 4096, 128 + (codepoint / 64) % 64, 128 + codepoint % 64]
  } else {
    values = [240 + codepoint / 262144, 128 + (codepoint / 4096) % 64, 128 + (codepoint / 64) % 64, 128 + codepoint % 64]
  }
  match bytes.from_ints(values) {
    Ok(raw) => raw.utf8() ?? ""
    Err(_) => ""
  }
}

pure hex_value(digits: Str) -> Int? {
  let alphabet = "0123456789abcdef"
  var value = 0
  for chr in digits.lower() {
    let at = alphabet.find(chr)
    return null if at == null
    value = value * 16 + at
  }
  value
}

pure decode_entities(text: Str) -> Str {
  guard "&" in text else { return text }
  var pieces: List[Str] = []
  var pos = 0
  let total = text.byte_len()
  while pos < total {
    let amp = text.find("&", pos)
    if amp == null {
      pieces += [text.byte_slice(pos, total - pos)]
      pos = total
      break
    }
    if amp > pos { pieces += [text.byte_slice(pos, amp - pos)] }
    let semicolon = text.find(";", amp + 1)
    if semicolon != null and semicolon - amp <= 40 {
      let body = text.byte_slice(amp + 1, semicolon - amp - 1)
      var decoded: Str? = null
      if body.starts_with("#x") or body.starts_with("#X") {
        let digits = body.byte_slice(2, body.byte_len() - 2)
        if digits != "" and rx"^[0-9A-Fa-f]+$".matches(digits) {
          if let value = hex_value(digits) { decoded = utf8_char(value) }
        }
      } else if body.starts_with("#") {
        let digits = body.byte_slice(1, body.byte_len() - 1)
        if digits != "" and rx"^[0-9]+$".matches(digits) {
          if let Ok(value) = digits.parse_int() { decoded = utf8_char(value) }
        }
      } else if body != "" and rx"^[A-Za-z][A-Za-z0-9]*$".matches(body) {
        if let Ok(value) = ENTITIES.get(body) { decoded = utf8_char(value) }
      }
      if decoded != null {
        pieces += [decoded ?? ""]
        pos = semicolon + 1
        continue
      }
    }
    pieces += ["&"]
    pos = amp + 1
  }
  pieces.join("")
}

pure scan_tag_name(html: Str, start: Int) -> Str {
  let total = html.byte_len()
  var index = start
  while index < total {
    let value = html.byte_at(index) ?? 0
    if is_space(value) or value == 47 or value == 62 { break }
    index += 1
  }
  html.byte_slice(start, index - start).lower()
}

pure parse_open_tag(html: Str, start: Int) -> OpenTag {
  let total = html.byte_len()
  var index = start
  while index < total {
    let value = html.byte_at(index) ?? 0
    if is_space(value) or value == 47 or value == 62 { break }
    index += 1
  }
  let name = html.byte_slice(start, index - start).lower()
  var attrs: List[Attr] = []
  var self_closing = false
  while index < total {
    let value = html.byte_at(index) ?? 0
    if is_space(value) { index += 1; continue }
    if value == 62 { index += 1; break }
    if value == 47 {
      var next = index + 1
      while next < total and is_space(html.byte_at(next) ?? 0) { next += 1 }
      if next < total and (html.byte_at(next) ?? 0) == 62 {
        self_closing = true
        index = next + 1
        break
      }
      index += 1
      continue
    }
    let name_start = index
    while index < total {
      let current = html.byte_at(index) ?? 0
      if is_space(current) or current == 61 or current == 47 or current == 62 { break }
      index += 1
    }
    let attr_name = html.byte_slice(name_start, index - name_start)
    while index < total and is_space(html.byte_at(index) ?? 0) { index += 1 }
    var attr_value = ""
    if index < total and (html.byte_at(index) ?? 0) == 61 {
      index += 1
      while index < total and is_space(html.byte_at(index) ?? 0) { index += 1 }
      if index < total {
        let quote = html.byte_at(index) ?? 0
        if quote == 34 or quote == 39 {
          index += 1
          let value_start = index
          while index < total and (html.byte_at(index) ?? 0) != quote { index += 1 }
          attr_value = decode_entities(html.byte_slice(value_start, index - value_start))
          if index < total { index += 1 }
        } else {
          let value_start = index
          while index < total {
            let current = html.byte_at(index) ?? 0
            if is_space(current) or current == 62 { break }
            index += 1
          }
          attr_value = decode_entities(html.byte_slice(value_start, index - value_start))
        }
      }
    }
    if attr_name != "" {
      var replaced = false
      var next_attrs: List[Attr] = []
      for attr in attrs {
        if attr.name == attr_name {
          next_attrs += [Attr(name: attr.name, value: attr_value)]
          replaced = true
        } else { next_attrs += [attr] }
      }
      attrs = if replaced { next_attrs } else { attrs + [Attr(name: attr_name, value: attr_value)] }
    }
  }
  OpenTag(name:, attrs:, self_closing:, end: index)
}

pure parse_close_tag(html: Str, lt: Int) -> CloseTag {
  let total = html.byte_len()
  var index = lt + 2
  let start = index
  while index < total {
    let value = html.byte_at(index) ?? 0
    if is_space(value) or value == 62 { break }
    index += 1
  }
  let name = html.byte_slice(start, index - start).lower()
  let gt = html.find(">", lt + 2)
  CloseTag(name:, end: if gt == null { total } else { gt + 1 })
}

pure implies_close(new_tag: Str, top: Str) -> Bool {
  if new_tag == "li" { return top == "li" }
  if new_tag == "p" { return top == "p" }
  if new_tag in ["h1", "h2", "h3", "h4", "h5", "h6", "address", "article", "aside", "blockquote", "details", "div", "dl", "fieldset", "figcaption", "figure", "footer", "form", "header", "hr", "main", "nav", "ol", "pre", "section", "table", "ul"] {
    return top == "p"
  }
  if new_tag == "tr" { return top in ["tr", "th", "td"] }
  if new_tag == "th" { return top == "th" }
  if new_tag == "td" { return top in ["thead", "th", "td"] }
  if new_tag == "body" { return top in ["head", "link", "script"] }
  if new_tag in ["select", "input", "output", "button", "datalist", "textarea"] {
    return top in ["input", "option", "optgroup", "select", "button", "datalist", "textarea"]
  }
  if new_tag == "option" { return top == "option" }
  if new_tag == "optgroup" { return top in ["optgroup", "option"] }
  if new_tag == "dd" or new_tag == "dt" { return top in ["dd", "dt"] }
  if new_tag == "rt" or new_tag == "rp" { return top in ["rt", "rp"] }
  if new_tag == "tbody" or new_tag == "tfoot" { return top in ["thead", "tbody"] }
  false
}

pure special_close_pattern(tag: Str) -> Regex {
  if tag == "script" { SCRIPT_CLOSE } else if tag == "style" { STYLE_CLOSE } else if tag == "title" { TITLE_CLOSE } else if tag == "textarea" { TEXTAREA_CLOSE } else { XMP_CLOSE }
}

pure find_special_close(html: Str, start: Int, tag: Str) -> SpecialClose? {
  let pattern = special_close_pattern(tag)
  let found = pattern.find(html)
  for hit in found {
    if hit.start >= start {
      let gt = html.find(">", hit.start)
      return SpecialClose(start: hit.start, end: if gt == null { html.byte_len() } else { gt + 1 })
    }
  }
  null
}

pure parse_element(html: Str, tag: Str, attrs: List[Attr], start: Int, open: List[Str], foreign: Bool) -> ParsedElement {
  let step = parse_nodes(html, start, [tag] + open, foreign)
  let node = Element(tag, attrs, step.nodes)
  if step.closed != null {
    if step.closed == tag {
      ParsedElement(node:, pos: step.pos, closed: null, implied_tag: null)
    } else {
      ParsedElement(node:, pos: step.pos, closed: step.closed, implied_tag: null)
    }
  } else if step.implied_tag != null {
    ParsedElement(node:, pos: step.pos, closed: null, implied_tag: step.implied_tag)
  } else {
    ParsedElement(node:, pos: step.pos, closed: null, implied_tag: null)
  }
}

pure parse_nodes(html: Str, start: Int, open: List[Str], foreign: Bool) -> ParsedNodes {
  var nodes: List[Node] = []
  var pos = start
  let total = html.byte_len()
  while pos < total {
    let lt = html.find("<", pos)
    if lt == null {
      let chunk = html.byte_slice(pos, total - pos)
      if chunk != "" { nodes += [Text(decode_entities(chunk))] }
      return ParsedNodes(nodes:, pos: total, closed: null, implied_tag: null)
    }
    if lt > pos {
      nodes += [Text(decode_entities(html.byte_slice(pos, lt - pos)))]
    }
    let second = html.byte_at(lt + 1) ?? 0
    if second == 33 {
      let start_comment = html.byte_slice(lt, 4)
      if start_comment == "<!--" {
        let end = html.find("-->", lt + 4)
        pos = if end == null { total } else { end + 3 }
      } else if start_comment == "<![C" {
        let end = html.find("]]>", lt + 4)
        pos = if end == null { total } else { end + 3 }
      } else {
        let end = html.find(">", lt + 2)
        pos = if end == null { total } else { end + 1 }
      }
      continue
    }
    if second == 63 {
      let end = html.find(">", lt + 2)
      pos = if end == null { total } else { end + 1 }
      continue
    }
    if second == 47 {
      let close = parse_close_tag(html, lt)
      pos = close.end
      if close.name == "br" {
        nodes += [Element("br", [], [])]
        continue
      }
      if close.name == "p" and !(close.name in open) {
        nodes += [Element("p", [], [])]
        continue
      }
      if close.name in open {
        return ParsedNodes(nodes:, pos:, closed: close.name, implied_tag: null)
      }
      continue
    }
    let tag_name = scan_tag_name(html, lt + 1)
    if !open.is_empty() and implies_close(tag_name, open[0]) {
      return ParsedNodes(nodes:, pos: lt, closed: null, implied_tag: tag_name)
    }
    let opened = parse_open_tag(html, lt + 1)
    let tag = opened.name
    pos = opened.end
    let child_foreign = if tag in FOREIGN_TAGS { true } else if tag in INTEGRATION_TAGS { false } else { foreign }
    if tag in VOID_TAGS or (opened.self_closing and child_foreign) {
      nodes += [Element(tag, opened.attrs, [])]
      continue
    }
    if tag in SPECIAL_TAGS {
      if let closing = find_special_close(html, pos, tag) {
        let content = html.byte_slice(pos, closing.start - pos)
        let children = if content == "" { [] } else if tag == "title" { [Text(decode_entities(content))] } else { [Text(content)] }
        nodes += [Element(tag, opened.attrs, children)]
        pos = closing.end
        continue
      }
      let content = html.byte_slice(pos, total - pos)
      let children = if content == "" { [] } else { [Text(content)] }
      nodes += [Element(tag, opened.attrs, children)]
      return ParsedNodes(nodes:, pos: total, closed: null, implied_tag: null)
    }
    let child = parse_element(html, tag, opened.attrs, pos, open, child_foreign)
    nodes += [child.node]
    pos = child.pos
    if child.closed != null {
      return ParsedNodes(nodes:, pos:, closed: child.closed, implied_tag: null)
    }
    if child.implied_tag != null {
      let upstream = child.implied_tag ?? ""
      if !open.is_empty() and implies_close(upstream, open[0]) {
        return ParsedNodes(nodes:, pos:, closed: null, implied_tag: upstream)
      }
      continue
    }
  }
  ParsedNodes(nodes:, pos:, closed: null, implied_tag: null)
}

## Parse an HTML document into a synthetic document element.
export pure parse_document(html: Str) -> Node {
  let parsed = parse_nodes(html, 0, [], false)
  Element("#document", [], parsed.nodes)
}

## One element's attributes in source order.
export pure node_attrs(node: Node) -> List[Attr] {
  match node {
    Text(_) => []
    Element(_, attrs, _) => attrs
  }
}

## One element's tag basis, or empty for a text node.
export pure node_tag(node: Node) -> Str {
  match node {
    Text(_) => ""
    Element(tag, _, _) => tag
  }
}

## One element's children, including text nodes.
export pure node_children(node: Node) -> List[Node] {
  match node {
    Text(_) => []
    Element(_, _, children) => children
  }
}

## One element's direct element children.
export pure element_children(node: Node) -> List[Node] {
  [child for child in node_children(node) if node_tag(child) != ""]
}

## The attribute value on a node, or null when absent.
export pure node_attr(node: Node?, name: Str) -> Str? {
  guard node != null else { return null }
  for attr in node_attrs(node) {
    if attr.name == name { return attr.value }
  }
  null
}

## Whether a node has an attribute.
export pure node_has_attr(node: Node, name: Str) -> Bool { node_attr(node, name) != null }

## The class tokens of a node.
export pure node_classes(node: Node) -> List[Str] {
  let value = node_attr(node, "class") ?? ""
  if value == "" { [] } else { value.fields() }
}

## Whether a node has every named class.
export pure has_classes(node: Node, classes: List[Str]) -> Bool {
  let found = node_classes(node)
  for cls in classes {
    if cls not in found { return false }
  }
  true
}

## All element descendants in document order.
export pure descendants(node: Node) -> List[Node] {
  match node {
    Text(_) => []
    Element(_, _, children) => collect {
      for child in children {
        if node_tag(child) != "" {
          yield child
          for nested in descendants(child) { yield nested }
        }
      }
    }
  }
}

## Raw text of a node and its descendants.
export pure text_content(node: Node) -> Str {
  match node {
    Text(value) => value
    Element(_, _, children) => {
      var pieces: List[Str] = []
      for child in children { pieces += [text_content(child)] }
      pieces.join("")
    }
  }
}

pure escape_text(value: Str) -> Str {
  value.replace("&", with: "&amp;").replace("<", with: "&lt;").replace(">", with: "&gt;").replace(nbsp_char(), with: "&#160;")
}

pure serialize_attr(attr: Attr) -> Str? {
  if attr.name in EMPTY_ATTRIBUTES and attr.value == "" {
    if attr.name in ["id", "class", "style"] { return null }
    return attr.name
  }
  let escaped = attr.value.replace("\"", with: "&quot;")
  f"{attr.name}=\"{escaped}\""
}

## Serialize a node as linkedom does.
export pure serialize_node(node: Node) -> Str {
  match node {
    Text(value) => escape_text(value)
    Element(tag, attrs, children) => {
      var out = f"<{tag}"
      for attr in attrs {
        if let rendered = serialize_attr(attr) { out += f" {rendered}" }
      }
      if tag in SERIALIZE_VOID { return out + ">" }
      out += ">"
      for child in children { out += serialize_node(child) }
      out + f"</{tag}>"
    }
  }
}

## The inner HTML of an element as linkedom serializes it.
export pure inner_html(node: Node) -> Str {
  var out = ""
  for child in node_children(node) { out += serialize_node(child) }
  out
}

## Collapse HTML whitespace as the archive records it.
export pure compact_whitespace(value: Str) -> Str {
  rx"\s+".replace(value.replace(nbsp_char(), with: " "), with: " ").trim()
}

## Compact text content of an optional element.
export pure element_text(node: Node?) -> Str {
  guard node != null else { return "" }
  compact_whitespace(text_content(node))
}

pure prose_walk(node: Node) -> List[Str] {
  match node {
    Text(value) => [value]
    Element(tag, _, children) => {
      if tag == "br" { return ["\n"] }
      var parts: List[Str] = []
      for child in children { parts += prose_walk(child) }
      if tag in BLOCK_TAGS { parts += ["\n\n"] }
      parts
    }
  }
}

## Normalized prose text of an element.
export pure prose_text(element: Node) -> Str {
  var parts: List[Str] = []
  for child in node_children(element) { parts += prose_walk(child) }
  let joined = parts.join("").replace(nbsp_char(), with: " ")
  rx"[ \t]+\n".replace(rx"\n[ \t]+".replace(rx"[ \t]{2,}".replace(rx"\n{3,}".replace(joined, with: "\n\n"), with: " "), with: "\n"), with: "\n").trim()
}

## The first element matching an id.
export pure find_by_id(root: Node, id: Str) -> Node? {
  match root {
    Text(_) => null
    Element(_, _, children) => {
      for child in children {
        if node_attr(child, "id") == id { return child }
        if let found = find_by_id(child, id) { return found }
      }
      null
    }
  }
}

## The first element matching a tag and all classes.
export pure find_classes(root: Node, classes: List[Str]) -> Node? {
  match root {
    Text(_) => null
    Element(_, _, children) => {
      for child in children {
        if has_classes(child, classes) { return child }
        if let found = find_classes(child, classes) { return found }
      }
      null
    }
  }
}

## Every element matching a tag and all classes.
export pure find_all_classes(root: Node, classes: List[Str]) -> List[Node] {
  match root {
    Text(_) => []
    Element(_, _, children) => collect {
      for child in children {
        if has_classes(child, classes) { yield child }
        for nested in find_all_classes(child, classes) { yield nested }
      }
    }
  }
}

## The first element matching a tag.
export pure find_tag(root: Node, tag: Str) -> Node? {
  match root {
    Text(_) => null
    Element(_, _, children) => {
      for child in children {
        if node_tag(child) == tag { return child }
        if let found = find_tag(child, tag) { return found }
      }
      null
    }
  }
}

## Every element matching a tag.
export pure find_all_tag(root: Node, tag: Str) -> List[Node] {
  match root {
    Text(_) => []
    Element(_, _, children) => collect {
      for child in children {
        if node_tag(child) == tag { yield child }
        for nested in find_all_tag(child, tag) { yield nested }
      }
    }
  }
}

## The first element matching a tag and class.
export pure find_tag_class(root: Node, tag: Str, cls: Str) -> Node? {
  match root {
    Text(_) => null
    Element(_, _, children) => {
      for child in children {
        if node_tag(child) == tag and cls in node_classes(child) { return child }
        if let found = find_tag_class(child, tag, cls) { return found }
      }
      null
    }
  }
}

## Every element matching a tag and class.
export pure find_all_tag_class(root: Node, tag: Str, cls: Str) -> List[Node] {
  match root {
    Text(_) => []
    Element(_, _, children) => collect {
      for child in children {
        if node_tag(child) == tag and cls in node_classes(child) { yield child }
        for nested in find_all_tag_class(child, tag, cls) { yield nested }
      }
    }
  }
}

## The first element matching a tag and an exact attribute value.
export pure find_tag_attr(root: Node, tag: Str, attr: Str, value: Str) -> Node? {
  match root {
    Text(_) => null
    Element(_, _, children) => {
      for child in children {
        if node_tag(child) == tag and node_attr(child, attr) == value { return child }
        if let found = find_tag_attr(child, tag, attr, value) { return found }
      }
      null
    }
  }
}

## Every element with an attribute that starts with a prefix.
export pure find_all_attr_prefix(root: Node, attr: Str, prefix: Str) -> List[Node] {
  [node for node in descendants(root) if (node_attr(node, attr) ?? "").starts_with(prefix)]
}

## Every element with an attribute that equals a suffix.
export pure find_all_attr_suffix(root: Node, attr: Str, suffix: Str) -> List[Node] {
  [node for node in descendants(root) if (node_attr(node, attr) ?? "").ends_with(suffix)]
}

## Every element of a tag with an attribute present.
export pure find_all_tag_attr(root: Node, tag: Str, attr: Str) -> List[Node] {
  [node for node in descendants(root) if node_tag(node) == tag and node_has_attr(node, attr)]
}

## Every element with an attribute present that starts with a prefix.
export pure find_all_attr_prefix_present(root: Node, attr: Str, prefix: Str) -> List[Node] {
  [node for node in descendants(root) if node_has_attr(node, attr) and (node_attr(node, attr) ?? "").starts_with(prefix)]
}

## Every element matching a tag and an exact attribute value.
export pure find_all_tag_attr_value(root: Node, tag: Str, attr: Str, value: Str) -> List[Node] {
  [node for node in descendants(root) if node_tag(node) == tag and node_attr(node, attr) == value]
}

## The first descendant of a class inside the first matching anchor suffix.
export pure find_label_under_suffix(root: Node, suffix: Str, cls: Str) -> Node? {
  for anchor in find_all_attr_suffix(root, "href", suffix) {
    if let label = find_classes(anchor, [cls]) { return label }
  }
  null
}
