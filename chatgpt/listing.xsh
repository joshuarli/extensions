##! Read saved conversation metadata and decide whether a listing is complete.

use history

type Row = {id: Str, title: Str?, create_time: Any, update_time: Any, is_archived: Bool}
type Page = {items: List[Any], total: Any}
type Item = {chat: history.Chat, archived: Bool}
## A null offset ends the scope, even if a stale total implies more pages.
export type Decoded = {items: List[Item], total: Float, nextOffset: Int?}

proc offset_at(instant: Int) -> Result[Int, Error] {
  let text = time.format_ms(instant / 1000000, "%Y-%m-%dT%H:%M:%S", utc: false)?
  let date = text.split("T")[0].split("-")
  let clock = text.split("T")[1].split(":")
  let wall = time.from_calendar(year: date[0].parse_int()?, month: date[1].parse_int()?, day: date[2].parse_int()?, hour: clock[0].parse_int()?, minute: clock[1].parse_int()?, second: clock[2].parse_int()?, utc: true)?
  wall - instant
}

proc local_instant(year: Int, month: Int, day: Int, hour: Int, minute: Int, second: Int) -> Result[Int, Error] {
  let wall = time.from_calendar(year: year, month: month, day: day, hour: hour, minute: minute, second: second, utc: true)?
  let first_offset = offset_at(wall)?
  let first = wall - first_offset
  let second_offset = offset_at(first)?
  if second_offset == first_offset { return first }
  let second = wall - second_offset
  let first_text = time.format_ms(first / 1000000, "%Y-%m-%dT%H:%M:%S", utc: false)?
  let wall_text = time.format_ms(wall / 1000000, "%Y-%m-%dT%H:%M:%S", utc: true)?
  if first_text == wall_text {
    if first < second { first } else { second }
  } else if first > second { first } else { second }
}

## Parse ISO calendar dates and timestamps as Date.parse does, truncating fractions to milliseconds.
export proc timestamp(text: Str) -> Result[Int, Error] {
  let parts = rx"^([0-9]{4})(?:-([0-9]{2})(?:-([0-9]{2})(?:[Tt ]([0-9]{2}):([0-9]{2})(?::([0-9]{2})(?:\.([0-9]+))?)?(Z|z|[+-][0-9]{2}:?[0-9]{2})?)?)?)?$".captures(text)
  guard parts.len() == 9 else { fail "Invalid conversation timestamp" }
  let clock = parts[4] != ""
  let year = parts[1].parse_int()?
  let month = if parts[2] == "" { 1 } else { parts[2].parse_int()? }
  let day = if parts[3] == "" { 1 } else { parts[3].parse_int()? }
  let hour = if parts[4] == "" { 0 } else { parts[4].parse_int()? }
  let minute = if parts[5] == "" { 0 } else { parts[5].parse_int()? }
  let second = if parts[6] == "" { 0 } else { parts[6].parse_int()? }
  let fraction = if parts[7] == "" { 0 } else { (parts[7] + "000")[..3].parse_int()? }
  let zone = parts[8]
  var offset = 0
  if zone != "" and zone != "Z" and zone != "z" {
    let digits = zone[1..].replace(":", with: "")
    let hours = digits[..2].parse_int()?
    let minutes = digits[2..].parse_int()?
    guard hours < 24 and minutes < 60 else { fail "Invalid conversation offset" }
    offset = (hours * 60 + minutes) * (if zone.starts_with("-") { -60000 } else { 60000 })
  }
  if hour == 24 and minute == 0 and second == 0 and fraction == 0 {
    let date = time.from_calendar(year: year, month: month, day: day, utc: true)?
    let tomorrow = time.format_ms(date / 1000000 + 86400000, "%Y-%m-%d", utc: true)?
    return timestamp(tomorrow + "T00:00" + zone)
  }
  let ns = if clock and zone == "" {
    local_instant(year: year, month: month, day: day, hour: hour, minute: minute, second: second)?
  } else {
    time.from_calendar(year: year, month: month, day: day, hour: hour, minute: minute, second: second, utc: true)?
  }
  ns / 1000000 + fraction - offset
}

## Parse a timestamp bound natively when it is a supported ISO form.
export proc bound(text: Str?) -> Int? {
  guard let value = text else { return null }
  timestamp(value) ?? null
}

## Parse a timestamp value as epoch milliseconds.
export proc millis(value: Any) -> Result[Int, Error] {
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
