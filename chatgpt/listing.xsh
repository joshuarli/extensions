##! Read saved conversation metadata and decide whether a listing is complete.

use history

type Row = {id: Str, title: Str?, create_time: Any, update_time: Any, is_archived: Bool}
type Page = {items: List[Any], total: Any}
type Item = {chat: history.Chat, archived: Bool}
## A null offset ends the scope, even if a stale total implies more pages.
export type Decoded = {items: List[Item], total: Float, nextOffset: Int?}

## Parse calendar dates and ISO timestamps, truncating fractional seconds to milliseconds.
export proc timestamp(text: Str) -> Result[Int, Error] {
  let parts = rx"^([0-9]{4})-([0-9]{2})-([0-9]{2})(T[0-9]{2}:[0-9]{2}(?::[0-9]{2}(?:\.[0-9]+)?)?|)(Z|[+-][0-9]{2}:?[0-9]{2}|)$".captures(text)
  guard parts.len() == 6 else { fail "Invalid conversation timestamp" }
  let clock = if parts[4] == "" { "00:00:00" } else { parts[4][1..] }
  let fields = clock.split(":")
  let seconds = if fields.len() == 3 { fields[2].split(".") } else { ["00"] }
  let fraction = if seconds.len() == 2 { (seconds[1] + "000")[..3].parse_int()? } else { 0 }
  let zone = parts[5]
  var offset = 0
  if zone != "" and zone != "Z" {
    let digits = zone[1..].replace(":", with: "")
    let hours = digits[..2].parse_int()?
    let minutes = digits[2..].parse_int()?
    guard hours < 24 and minutes < 60 else { fail "Invalid conversation offset" }
    offset = (hours * 60 + minutes) * (if zone.starts_with("-") { -60000 } else { 60000 })
  }
  let ns = time.from_calendar(year: parts[1].parse_int()?, month: parts[2].parse_int()?, day: parts[3].parse_int()?, hour: fields[0].parse_int()?, minute: fields[1].parse_int()?, second: seconds[0].parse_int()?, utc: parts[4] == "" or zone != "")?
  ns / 1000000 + fraction - offset
}

## Leave local wall times and dates outside the native calendar to Date.parse.
export proc bound(text: Str?) -> Int? {
  guard let value = text else { return null }
  if value.byte_len() != 10 and !rx"T.*(Z|[+-][0-9]{2}:?[0-9]{2})$".matches(value) { return null }
  timestamp(value) ?? null
}

proc millis(value: Any) -> Result[Int, Error] {
  if value == null { return 0 }
  if let Ok(text) = value.require(Str) {
    guard let ms = bound(text) else { fail "Unsupported timestamp" }
    return ms
  }
  let seconds = if let Ok(n) = value.require(Int) { n.float() } else { value.require(Float)? }
  let ms = seconds * 1000.0
  guard ms >= -9007199254740991.0 and ms <= 9007199254740991.0 else { fail "Timestamp outside safe integer range" }
  if ms < 0.0 and ms >= -0.5 { fail "Negative zero requires host rounding" }
  let lower = ms.floor()?
  if ms - lower.float() >= 0.5 { lower + 1 } else { lower }
}

proc chat(value: Any) -> Result[Item, Error] {
  let fields = value.require(Map[Any])?
  guard "title" in fields and "create_time" in fields and "update_time" in fields else { fail "Missing conversation metadata" }
  let row = fields.require(Row)?
  let ref = history.Chat(id: row.id, title: row.title ?? "", createdMs: millis(row.create_time)?, updatedMs: millis(row.update_time)?)
  Item(chat: ref, archived: row.is_archived)
}

## Normalize a single page without retaining earlier pages in the decoder.
export proc decode(value: Any, offset: Int) -> Result[Decoded, Error] {
  let malformed = f"Malformed conversations response at offset {offset}"
  guard let page = value.require(Page) else { fail malformed }
  let total = page.total
  guard total.require(Int) is Ok(_) or total.require(Float) is Ok(_) else { fail malformed }
  let count = if let Ok(n) = total.require(Int) { n.float() } else { total.require(Float)? }
  let items: List[Item] = collect {
    for index, item in page.items {
      guard let entry = chat(item) else { fail f"Malformed conversation row at index {index} in page at offset {offset}" }
      yield entry
    }
  }
  let next = offset + items.len()
  Decoded(items:, total: count, nextOffset: if items.is_empty() or next.float() >= count { null } else { next })
}

## Accumulate one complete page. Only the end of the listing establishes coverage.
export proc add(previous: history.Listing, value: Any, stopped: Bool) -> Result[history.Listing, Error] {
  guard !previous.enumerated else { fail "Conversation listing already complete" }
  let page = decode(value, previous.chats.len())?
  let chats = previous.chats + [item.chat for item in page.items]
  history.Listing(chats:, pages: previous.pages + 1, enumerated: !stopped and page.nextOffset == null)
}
