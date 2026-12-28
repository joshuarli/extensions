##! Extract chapter markers from InnerTube responses.

## A chapter title and start in seconds.
export type Chapter = {title: Str, start: Float}

pure text(value: Any, path_: List[Any]) -> Str? {
  json.get(value, path_, null).require(Str) ?? null
}

pure timestamp(value: Str) -> Float? {
  let parts = value.trim().split(":")
  if parts.len() != 2 and parts.len() != 3 { return null }
  var seconds = 0.0
  for part in parts {
    let parsed = if part.trim() == "" { 0.0 } else { part.parse_float() ?? null }
    if parsed == null { return null }
    seconds = seconds * 60.0 + parsed
  }
  seconds
}

pure add(chapters: List[Chapter], title: Str?, start: Float?) -> List[Chapter] {
  if title == null or title == "" or start == null { return chapters }
  let second = start.floor() ?? 0
  var output = chapters
  for index, old in output {
    if old.title == title and (old.start.floor() ?? 0) == second {
      if start > old.start { output[index] = Chapter(title:, start:) }
      return output
    }
  }
  output + [Chapter(title:, start:)]
}

pure visit(value: Any, found: List[Chapter]) -> List[Chapter] {
  var result = found
  if let Ok(rows) = value.require(List[Any]) {
    for row in rows { result = visit(row, result) }
  } else if let Ok(object) = value.require(Map[Any]) {
    if let Ok(rows) = json.get(object, ["chapters"], null).require(List[Any]) {
      for row in rows {
        let title = text(row, ["chapterRenderer", "title", "simpleText"])
        let raw = json.get(row, ["chapterRenderer", "timeRangeStartMillis"], null)
        let number = if let Ok(n) = raw.require(Float) { n } else if let Ok(n) = raw.require(Int) { n.float() } else { null }
        result = add(result, title, if number == null { null } else { number / 1000.0 })
      }
    }
    let title = text(object, ["macroMarkersListItemRenderer", "title", "simpleText"])
    let label = text(object, ["macroMarkersListItemRenderer", "timeDescription", "simpleText"]) ?? ""
    result = add(result, title, timestamp(label))
    for value in object.values() { result = visit(value, result) }
  }
  result
}

## Extract, deduplicate, and order chapter markers.
export pure extract(value: Any) -> List[Chapter] {
  visit(value, []) |> sort-by { .start } |> collect
}
