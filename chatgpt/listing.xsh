##! Read saved conversation metadata and decide whether a listing is complete.

use history

type Row = {id: Str, title: Str?, create_time: Any, update_time: Any, is_archived: Bool}
type Page = {items: List[Any], total: Any}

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

proc millis(value: Any) -> Result[Int, Error] {
  if value == null { return 0 }
  if let Ok(seconds) = value.require(Int) { return (seconds.float() * 1000.0 + 0.5).floor() }
  if let Ok(seconds) = value.require(Float) { return (seconds * 1000.0 + 0.5).floor() }
  timestamp(value.require(Str)?)
}

proc chat(value: Any) -> Result[history.Chat, Error] {
  let fields = value.require(Map[Any])?
  guard "title" in fields and "create_time" in fields and "update_time" in fields else { fail "Missing conversation metadata" }
  let row = fields.require(Row)?
  history.Chat(id: row.id, title: row.title ?? "", createdMs: millis(row.create_time)?, updatedMs: millis(row.update_time)?)
}

## Accumulate one complete page. Only the end of the listing establishes coverage.
export proc add(previous: history.Listing, value: Any, stopped: Bool) -> Result[history.Listing, Error] {
  guard !previous.enumerated else { fail "Conversation listing already complete" }
  let offset = previous.chats.len()
  let malformed = f"Malformed conversations response at offset {offset}"
  guard let page = value.require(Page) else { fail malformed }
  let total = page.total
  guard total.require(Int) is Ok(_) or total.require(Float) is Ok(_) else { fail malformed }
  let count = if let Ok(n) = total.require(Int) { n.float() } else { total.require(Float)? }
  let chats: List[history.Chat] = collect {
    for index, item in page.items {
      guard let entry = chat(item) else { fail f"Malformed conversation row at index {index} in page at offset {offset}" }
      yield entry
    }
  }
  let complete = !stopped and (chats.is_empty() or (offset + chats.len()).float() >= count)
  history.Listing(chats: previous.chats + chats, pages: previous.pages + 1, enumerated: complete)
}
