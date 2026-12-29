##! Decode Hacker News API items.

use thread

## Invalid or unavailable public API item.
export error DecodeError = Invalid

pure integer(value: Any) -> Int? {
  if let Ok(n) = value.require(Int) {
    return null when n < -9007199254740991 or n > 9007199254740991
    return n
  }
  if let Ok(n) = value.require(Float) {
    return null when n < -9007199254740991.0 or n > 9007199254740991.0
    let whole = n.floor() ?? 0
    return whole when whole.float() == n
  }
  null
}

pure item_id(value: Any) -> Int? {
  let number = integer(value)
  return null when number == null
  let n = number?
  return null when n <= 0 or n > 9007199254740991
  n
}

pure ids(value: Any) -> List[Int]? {
  let values = value.require(List[Any]) ?? null
  return null when values == null
  let result: List[Int] = collect {
    for entry in values? {
      let found = item_id(entry)
      return null when found == null
      yield found?
    }
  }
  result
}

pure malformed(id: Int) -> Error { DecodeError.Invalid(f"Malformed response for HN item {id}.") }

## Validate one API response and return its graph fields.
export pure decode(value: Any, expected: Int) -> Result[thread.Item, Error] {
  guard value != null else { return Err(DecodeError.Invalid(f"HN item {expected} is unavailable.")) }
  let fields = if let Ok(found) = value.require(Map[Any]) {
    found
  } else {
    return Err(malformed(expected))
  }
  return Err(malformed(expected)) when item_id(fields.get("id") ?? null) != expected
  var kind: thread.Kind? = null
  if "type" in fields {
    kind = if let Ok(found) = fields["type"].require(thread.Kind) {
      found
    } else {
      return Err(malformed(expected))
    }
  }
  var deleted = false
  var dead = false
  if "deleted" in fields { deleted = fields["deleted"].require(Bool) ?? { |_| return Err(malformed(expected)) } }
  if "dead" in fields { dead = fields["dead"].require(Bool) ?? { |_| return Err(malformed(expected)) } }
  return Err(malformed(expected)) when kind == null and ! deleted and ! dead
  for key in ["by", "title", "text", "url"] {
    if key in fields and fields[key].require(Str) is Err(_) { return Err(malformed(expected)) }
  }
  for key in ["time", "score", "descendants"] {
    return Err(malformed(expected)) when key in fields and integer(fields[key]) == null
  }
  var parent = null
  var poll = null
  if "parent" in fields { parent = item_id(fields["parent"]); return Err(malformed(expected)) when parent == null }
  if "poll" in fields { poll = item_id(fields["poll"]); return Err(malformed(expected)) when poll == null }
  var kids = []
  var parts = []
  if "kids" in fields {
    let found = ids(fields["kids"])
    return Err(malformed(expected)) when found == null
    kids = found?
  }
  if "parts" in fields {
    let found = ids(fields["parts"])
    return Err(malformed(expected)) when found == null
    parts = found?
  }
  let display = thread.Fields(
    by: (fields.get("by") ?? null).require(Str) ?? null,
    title: (fields.get("title") ?? null).require(Str) ?? null,
    text: (fields.get("text") ?? null).require(Str) ?? null,
    url: (fields.get("url") ?? null).require(Str) ?? null,
    time: integer(fields.get("time") ?? null),
    score: integer(fields.get("score") ?? null),
    descendants: integer(fields.get("descendants") ?? null),
    has_kids: "kids" in fields, has_parts: "parts" in fields,
    has_deleted: "deleted" in fields, has_dead: "dead" in fields,
  )
  thread.Item(id: expected, kind:, parent:, poll:, kids:, parts:, deleted:, dead:, fields: display)
}

proc remaining(deadline: Int) -> Result[Int, Error] {
  let left = (deadline - time.monotonic()?) / 1000000
  if left <= 0 { fail "HN archive deadline exceeded." }
  if left > 15000 { 15000 } else { left }
}

## Fetch a ranked batch, retrying only transient failures within the thread deadline.
export proc fetch(ids: List[Int], deadline: Int) -> Result[List[thread.Item], Error] {
  var pending = ids
  var items: Map[thread.Item] = {}
  for attempt in [0, 1] {
    if attempt == 1 {
      guard remaining(deadline)? > 500 else { fail "HN archive deadline exceeded." }
      time.sleep(500ms)
    }
    let timeout = time.millis(remaining(deadline)?)
    let requests = [{method: "GET", url: f"https://hacker-news.firebaseio.com/v0/item/{id}.json", timeout: timeout, redirects: 0, fail_status: false} for id in pending]
    let results = net.request_many({requests: requests, concurrency: 8, pool: "hn"})?
    let again: List[Int] = collect {
      for i in range(pending.len()) {
        let id = pending[i]
        let result = results[i]
        if let Err(error) = result {
          if attempt == 0 {
            yield id
            continue
          }

          fail f"HN item {id} request failed: {error.message}"
        }

        let response = result?
        let status = response.status
        if attempt == 0 and (status == 429 or status >= 500) {
          yield id
          continue
        }

        if status < 200 or status >= 300 { fail f"HN item {id}: HTTP {status}." }
        if response.truncated { fail f"HN item {id}: truncated response." }
        let value = json.decode(response.body.decode_lossy()) ?? { |error|
          fail f"HN item {id}: could not read JSON: {error.message}"
        }
        items[f"{id}"] = decode(value, id)?
      }
    }
    let _ = remaining(deadline)?
    break when again.is_empty()
    pending = again
  }
  [items[f"{id}"] for id in ids]
}
