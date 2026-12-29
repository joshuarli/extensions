##! Render transcript metadata as YAML frontmatter.

pure field(value: Any, path_: List[Any]) -> Str? {
  let found = json.get(value, path_, null)
  if let Ok(text) = found.require(Str) {
    return text when text.trim() != ""
  }
  null
}

## Render metadata and transcript in the same order as the CLI.
export pure markdown(values: Map[Str], transcript: Str) -> Result[Str, Error] {
  var lines = ["---"]
  for key in ["title", "author", "published", "source", "site", "description", "language"] {
    continue when key not in values or values[key].trim() == ""
    let value = values[key]
    if key == "author" {
      lines += ["author:", f"  - {json.encode(f"[[{value}]]", ensure_ascii: false)?}"]
    } else {
      lines += [f"{key}: {json.encode(value, ensure_ascii: false)?}"]
    }
  }
  lines += ["---"]
  f"{lines.join("\n")}\n\n{transcript.trim()}\n"
}

## Encode the metadata keys present on the player for JSON output.
export pure details(player: Any, source: Str, language: Str?) -> Map[Str] {
  var result: Map[Str] = {source, site: "YouTube"}
  if let title = field(player, ["videoDetails", "title"]) { result["title"] = title }
  if let author = field(player, ["videoDetails", "author"]) { result["author"] = author }
  if let description = field(player, ["videoDetails", "shortDescription"]) { result["description"] = description }
  if let published = field(player, ["microformat", "playerMicroformatRenderer", "publishDate"]) { result["published"] = published }
  if language != null and language != "" { result["language"] = language? }
  result
}
