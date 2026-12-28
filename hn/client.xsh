##! Decode Hacker News API items.

use thread

## Invalid or unavailable public API item.
export error DecodeError = Invalid
## Validated graph fields and display fields from one public item.
export type Item = {graph: thread.Item, by: Str?, time: Int?, title: Str?, text: Str?, url: Str?, score: Int?, descendants: Int?}

pure integer(value: Any) -> Int? {
  if let Ok(n) = value.require(Int) {
    if n < -9007199254740991 or n > 9007199254740991 { return null }
    return n
  }
  if let Ok(n) = value.require(Float) {
    if n < -9007199254740991.0 or n > 9007199254740991.0 { return null }
    let whole = n.floor() ?? 0
    if whole.float() == n { return whole }
  }
  null
}

pure id(value: Any) -> Int? {
  let number = integer(value)
  if number == null { return null }
  let n = number?
  if n <= 0 or n > 9007199254740991 { return null }
  n
}

pure ids(value: Any) -> List[Int]? {
  let values = value.require(List[Any]) ?? null
  if values == null { return null }
  var result: List[Int] = []
  for value in values? {
    let found = id(value)
    if found == null { return null }
    result += [found?]
  }
  result
}

pure malformed(id: Int) -> Error { DecodeError.Invalid(f"Malformed response for HN item {id}.") }
pure text(fields: Map[Any], key: Str) -> Str? { (fields.get(key) ?? null).require(Str) ?? null }

## Validate one API response and return its graph fields.
export pure decode(value: Any, expected: Int) -> Result[Item, Error] {
  if value == null { return Err(DecodeError.Invalid(f"HN item {expected} is unavailable.")) }
  let fields = match value.require(Map[Any]) {
    Ok(found) => found
    Err(_) => { return Err(malformed(expected)) }
  }
  if id(fields.get("id") ?? null) != expected { return Err(malformed(expected)) }
  var kind: thread.Kind? = null
  if "type" in fields {
    kind = match fields["type"].require(thread.Kind) {
      Ok(found) => found
      Err(_) => { return Err(malformed(expected)) }
    }
  }
  var deleted = false
  var dead = false
  if "deleted" in fields { deleted = fields["deleted"].require(Bool) ?? { |error| return Err(malformed(expected)) } }
  if "dead" in fields { dead = fields["dead"].require(Bool) ?? { |error| return Err(malformed(expected)) } }
  if kind == null and !deleted and !dead { return Err(malformed(expected)) }
  for key in ["by", "title", "text", "url"] {
    if key in fields and fields[key].require(Str) is Err(_) { return Err(malformed(expected)) }
  }
  for key in ["time", "score", "descendants"] {
    if key in fields and integer(fields[key]) == null { return Err(malformed(expected)) }
  }
  var parent: Int? = null
  var poll: Int? = null
  if "parent" in fields { parent = id(fields["parent"]); if parent == null { return Err(malformed(expected)) } }
  if "poll" in fields { poll = id(fields["poll"]); if poll == null { return Err(malformed(expected)) } }
  var kids: List[Int] = []
  var parts: List[Int] = []
  if "kids" in fields {
    let found = ids(fields["kids"])
    if found == null { return Err(malformed(expected)) }
    kids = found?
  }
  if "parts" in fields {
    let found = ids(fields["parts"])
    if found == null { return Err(malformed(expected)) }
    parts = found?
  }
  let graph = thread.Item(id: expected, kind: kind, parent: parent, poll: poll, kids: kids, parts: parts, deleted: deleted, dead: dead)
  Item(graph: graph, by: text(fields, "by"), time: integer(fields.get("time") ?? null), title: text(fields, "title"), text: text(fields, "text"), url: text(fields, "url"), score: integer(fields.get("score") ?? null), descendants: integer(fields.get("descendants") ?? null))
}
