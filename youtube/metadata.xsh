##! Render transcript metadata as YAML frontmatter.

pure field(value: Any, path_: List[Any]) -> Str? {
  let found = json.get(value, path_, null)
  if let Ok(text) = found.require(Str) {
    if text.trim() != "" { return text }
  }
  null
}

pure add(lines: List[Str], key: Str, value: Str?) -> Result[List[Str], Error] {
  if value == null or value.trim() == "" { return lines }
  lines + [f"{key}: {json.encode(value)?}"]
}

## Render metadata and transcript in the same order as the CLI.
export pure markdown(player: Any, source: Str, language: Str?, transcript: Str) -> Result[Str, Error] {
  var lines = ["---"]
  lines = add(lines, "title", field(player, ["videoDetails", "title"]))?
  if let author = field(player, ["videoDetails", "author"]) {
    lines += ["author:", f"  - {json.encode(f"[[{author}]]")?}"]
  }
  lines = add(lines, "published", field(player, ["microformat", "playerMicroformatRenderer", "publishDate"]))?
  lines = add(lines, "source", source)?
  lines = add(lines, "site", "YouTube")?
  lines = add(lines, "description", field(player, ["videoDetails", "shortDescription"]))?
  lines = add(lines, "language", language)?
  lines += ["---"]
  f"{lines.join("\n")}\n\n{transcript.trim()}\n"
}
