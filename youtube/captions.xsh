##! Parse YouTube caption XML.

use srt

const HEX = "0123456789abcdef"

pure hex4(value: Int) -> Str {
  let digits = [(value / 4096) % 16, (value / 256) % 16, (value / 16) % 16, value % 16]
  [HEX[digit..digit + 1] for digit in digits].join("")
}

pure scalar(value: Int) -> Result[Str, Error] {
  fail "Invalid Unicode code point" if value < 0 or value > 1114111
  let escaped = if value < 65536 { f"\\u{hex4(value)}" } else {
    let shifted = value - 65536
    f"\\u{hex4(55296 + shifted / 1024)}\\u{hex4(56320 + shifted % 1024)}"
  }
  json.decode(f"\"{escaped}\"")?.require(Str)
}

pure number(text: Str, base: Int) -> Int {
  var value = 0
  for character in text.lower() {
    let digit = HEX.find(character) ?? 0
    value = value * base + digit
  }
  value
}

pure entities(input: Str) -> Result[Str, Error] {
  var text = input.replace("&amp;", with: "&").replace("&lt;", with: "<").replace("&gt;", with: ">").replace("&quot;", with: "\"").replace("&#39;", with: "'").replace("&apos;", with: "'")
  for match_ in rx"&#x([0-9a-fA-F]+);|&#([0-9]+);".find(text) {
    let item = match_.text
    let is_hex = item.starts_with("&#x")
    let digits = if is_hex { item[3..item.count_chars() - 1] } else { item[2..item.count_chars() - 1] }
    text = text.replace(item, with: scalar(number(digits, if is_hex { 16 } else { 10 }))?)
  }
  text
}

pure clean(text: Str) -> Result[Str, Error] {
  entities(rx"\s{2,}".replace(text.replace("\n", with: " "), with: " "))?.trim()
}

## Decode the srv3 and legacy caption formats used by the CLI.
export pure parse(xml: Str) -> Result[List[srt.Segment], Error] {
  var result: List[srt.Segment] = []
  for item in rx"""(?s)<p\s+t="(\d+)"[^>]*>(.*?)</p>""".find(xml) {
    let parts = rx"""(?s)<p\s+t="(\d+)"[^>]*>(.*?)</p>""".captures(item.text)
    let nested = rx"<s[^>]*>([^<]*)</s>".find(parts[2])
    let body = if nested.is_empty() { rx"<[^>]+>".replace(parts[2], with: "") } else { [rx"<s[^>]*>([^<]*)</s>".captures(piece.text)[1] for piece in nested].join("") }
    let text = clean(body)?
    if text != "" { result += [srt.Segment(start: (parts[1].parse_int()?).float() / 1000.0, text:)] }
  }
  if !result.is_empty() { return result }
  for item in rx"""(?s)<text\s+start="([^"]*)"[^>]*>(.*?)</text>""".find(xml) {
    let parts = rx"""(?s)<text\s+start="([^"]*)"[^>]*>(.*?)</text>""".captures(item.text)
    let text = clean(rx"<[^>]+>".replace(parts[2], with: ""))?
    if text != "" { result += [srt.Segment(start: parts[1].parse_float()?, text:)] }
  }
  result
}
