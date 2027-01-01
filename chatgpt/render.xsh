##! Render a conversation body as clean Markdown with no metadata.

use media

type Walked = {visited: Set[Str], blocks: List[Str]}

pure role_label(role: Str) -> Str {
  match role {
    "user" => "User"
    "assistant" => "Assistant"
    "tool" => "Tool"
    else => role
  }
}

pure text_of(value: Any) -> Str? {
  match value.require(Str) {
    Ok(found) => if found == "" { null } else { found }
    Err(_) => null
  }
}

pure parts_text(parts: Any) -> Str? {
  match parts.require(List[Any]) {
    Ok(items) => {
      var texts: List[Str] = []
      for item in items {
        if let text = text_of(item) { texts += [text] }
      }
      if texts.is_empty() { null } else { texts.join("\n\n") }
    }
    Err(_) => null
  }
}

pure message_text(content: Map[Any]) -> Str? {
  let kind = json.get(content, ["content_type"], null).require(Str) ?? ""
  match kind {
    "text" => parts_text(json.get(content, ["parts"], null))
    "multimodal_text" => parts_text(json.get(content, ["parts"], null))
    "code" => {
      let text = text_of(json.get(content, ["text"], null))
      let language = json.get(content, ["language"], null).require(Str) ?? ""
      if text == null { null } else if language == "" { "```\n" + text + "\n```" } else { "```" + language + "\n" + text + "\n```" }
    }
    "execution_output" => {
      let text = text_of(json.get(content, ["text"], null))
      if text == null { null } else { "```\n" + text + "\n```" }
    }
    else => null
  }
}

pure attachment_notes(message: Map[Any], pointers: List[media.Pointer]) -> List[Str] {
  let attachments = json.get(message, ["metadata", "attachments"], null).require(List[Any]) ?? []
  var notes: List[Str] = []
  for attachment in attachments {
    guard let fields = attachment.require(Map[Any]) else { continue }
    let file_id = json.get(fields, ["id"], null).require(Str) ?? ""
    let lib_id = json.get(fields, ["library_file_id"], null).require(Str) ?? ""
    let name = json.get(fields, ["name"], null).require(Str) ?? ""
    var pointer: media.Pointer? = null
    for candidate in pointers {
      if candidate.id == file_id or candidate.id == lib_id { pointer = candidate; break }
    }
    if pointer == null or pointer?.filename == null { continue }
    notes += ["Attached: " + (if name == "" { pointer?.id ?? "" } else { name }) + " — media/" + (pointer?.filename ?? "")]
  }
  notes
}

proc walk_node(node_id: Str, mapping: Map[Any], pointers: List[media.Pointer], state: Walked) -> Result[Walked, Error] {
  if node_id in state.visited { return state }
  var next = state
  next.visited = next.visited.add(node_id)
  guard let node = mapping[node_id].require(Map[Any]) else { return next }
  match json.get(node, ["message"], null).require(Map[Any]) {
    Ok(message) => {
    match json.get(message, ["content"], null).require(Map[Any]) {
      Ok(content) => {
      let role = json.get(message, ["author", "role"], null).require(Str) ?? ""
      let body = message_text(content)
      let notes = attachment_notes(message, pointers)
      if body != null or !notes.is_empty() {
        var block = "## " + role_label(role)
        if body != null { block += "\n\n" + body }
        for note in notes { block += "\n\n" + note }
        next.blocks += [block]
      }
      }
      Err(_) => ()
    }
    }
    Err(_) => ()
  }
  for child in json.get(node, ["children"], null).require(List[Any]) ?? [] {
    if let child_id = text_of(child) {
      next = walk_node(child_id, mapping, pointers, next)?
    }
  }
  Ok(next)
}

## Render one conversation body as Markdown: a title and role sections, nothing else.
export proc render(body: Any, title: Str, pointers: List[media.Pointer]) -> Result[Str, Error] {
  guard let fields = body.require(Map[Any]) else { fail "Conversation did not return a record object." }
  guard let mapping = json.get(fields, ["mapping"], null).require(Map[Any]) else { fail "Conversation did not return a record object." }
  var state = Walked(visited: set.empty(), blocks: [])
  for key in mapping.keys() {
    if key == "client-created-root" {
      state = walk_node(key, mapping, pointers, state)?
    }
  }
  if state.blocks.is_empty() {
    fail "Conversation has no readable messages."
  }
  let heading = if title == "" { "Untitled" } else { title }
  Ok("# " + heading + "\n\n" + state.blocks.join("\n\n") + "\n")
}
