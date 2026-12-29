##! Text, number and date formatting shared by both offline pages.

use stdlib.html as markup
use model

## Text split around the matches of a pattern.
export type Piece = {text: Str, hit: Bool}
type Moment = {year: Int, month: Int, day: Int, hour: Int, minute: Int}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
const DAY = 86400000

## A string field, empty when absent.
export pure field(value: Any, keys: List[Any]) -> Str { model.text(value, keys) ?? "" }

## Escape text for HTML content and double-quoted attributes.
export pure escape(value: Str) -> Str {
  markup.escape(value)
}

## Group digits by thousands.
export pure number(value: Int) -> Str {
  var rest = value
  var out = ""
  while rest >= 1000 {
    out = f",{f"{rest % 1000 + 1000}"[1..]}{out}"
    rest = rest / 1000
  }
  f"{rest}{out}"
}

## Split text into matches and the text between them.
export pure pieces(value: Str, pattern: Regex) -> List[Piece] {
  var last = 0
  let out: List[Piece] = collect {
    for found in pattern.find(value) {
      yield Piece(value.byte_slice(last, found.start - last), false) when found.start > last
      yield Piece(found.text, true)
      last = found.end
    }
    if last < value.byte_len() { yield Piece(value.byte_slice(last, value.byte_len() - last), false) }
  }
  out
}

pure integer(value: Str) -> Int { value.parse_int() ?? 0 }

pure days(year: Int, month: Int, day: Int) -> Int {
  let y = if month <= 2 { year - 1 } else { year }
  let m = (month + 9) % 12
  365 * y + y / 4 - y / 100 + y / 400 + (153 * m + 2) / 5 + day - 719469
}

pure moment(ms: Int) -> Moment {
  let z = ms / DAY + 719468
  let era = z / 146097
  let doe = z - era * 146097
  let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365
  let doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
  let mp = (5 * doy + 2) / 153
  let month = if mp < 10 { mp + 3 } else { mp - 9 }
  let minutes = ms % DAY / 60000
  Moment(year: yoe + era * 400 + (if month <= 2 { 1 } else { 0 }), month:, day: doy - (153 * mp + 2) / 5 + 1, hour: minutes / 60, minute: minutes % 60)
}

pure offset(zone: Str) -> Int {
  if zone == "Z" { return 0 }
  let digits = zone[1..].replace(":", with: "")
  let sign = if zone.starts_with("-") { -1 } else { 1 }
  sign * (integer(digits[..2]) * 60 + integer(digits[2..])) * 60000
}

## Milliseconds since 1970 for an X or ISO time, or null when the text is neither.
export pure epoch(value: Str?) -> Int? {
  return null if value == null
  let x = rx"^[A-Za-z]{3} ([A-Za-z]{3}) ([0-9]{1,2}) ([0-9]{2}):([0-9]{2}):([0-9]{2}) ([+-][0-9]{4}) ([0-9]{4})$".captures(value)
  if x.len() == 8 {
    for month, name in MONTHS {
      if name == x[1] {
        return days(integer(x[7]), month + 1, integer(x[2])) * DAY + integer(x[3]) * 3600000 + integer(x[4]) * 60000 + integer(x[5]) * 1000 - offset(x[6])
      }
    }
  }
  let iso = rx"^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(\.[0-9]+|)(Z|[+-][0-9]{2}:?[0-9]{2})$".captures(value)
  return null if iso.len() != 9
  let fraction = (iso[7].replace(".", with: "") + "000")[..3]
  days(integer(iso[1]), integer(iso[2]), integer(iso[3])) * DAY + integer(iso[4]) * 3600000 + integer(iso[5]) * 60000 + integer(iso[6]) * 1000 + integer(fraction) - offset(iso[8])
}

## A UTC time as in Jan 5, 2024 · 3:04 PM.
export pure stamp(value: Str?) -> Str {
  let ms = epoch(value)
  return "unknown date" if ms == null
  let at = moment(ms)
  let hour = if at.hour % 12 == 0 { 12 } else { at.hour % 12 }
  f"{MONTHS[at.month - 1]} {at.day}, {at.year} · {hour}:{f"{at.minute + 100}"[1..]} {if at.hour < 12 { "AM" } else { "PM" }}"
}
