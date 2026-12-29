##! Match JSON.stringify on recursively key-sorted archive data.

type Key = {name: Str, rank: Str}

pure order(name: Str) -> Result[Str, Error] {
  # JavaScript enumerates array indices first, then orders keys by UTF-16 code units.
  if rx"^(0|[1-9][0-9]{0,9})$".matches(name) and name.parse_int()? < 4294967295 {
    return "0" + "0".repeat(10 - name.byte_len())? + name
  }
  "1" + utf16_order(name)
}

## Compare JavaScript strings by UTF-16 code units, including supplementary characters.
export pure utf16_order(name: Str) -> Str {
  let chars: List[Str] = collect {
    for ch in name {
      let code = ch.ord() ?? 0
      yield (if code < 57344 { "0" } else if code > 65535 { "1" } else { "2" }) + ch
    }
  }
  chars.join("")
}

pure decimal(n: Float) -> Result[Str, Error] {
  return "0" if n == 0.0
  let raw = json.encode(n)?
  if !("e" in raw) {
    return if raw.ends_with(".0") { raw[..raw.count_chars() - 2] } else { raw }
  }
  let fields = raw.split("e")
  let exponent = fields[1].parse_int()?
  return raw if exponent < -6 or exponent >= 21
  let sign = if raw.starts_with("-") { "-" } else { "" }
  let digits = fields[0].replace("-", with: "").replace(".", with: "")
  let point = exponent + 1
  return sign + "0." + "0".repeat(-point)? + digits if point <= 0
  return sign + digits + "0".repeat(point - digits.byte_len())? if point >= digits.byte_len()
  sign + digits[..point] + "." + digits[point..]
}

## Encode the exact input bytes used for node and record digests.
export pure encode(value: Any) -> Result[Str, Error] {
  if let Ok(fields) = value.require(Map[Any]) {
    # The reference canonicalizer assigns to a plain JS object. __proto__ is not an own property there.
    let keys = [Key(name:, rank: order(name)?) for name in fields.keys() if name != "__proto__"]
    let sorted = keys |> sort-by { .rank } |> collect
    let pairs = [json.encode(key.name)? + ":" + encode(fields[key.name])? for key in sorted]
    return "{" + pairs.join(",") + "}"
  }
  if let Ok(items) = value.require(List[Any]) {
    let parts = [encode(item)? for item in items]
    return "[" + parts.join(",") + "]"
  }
  if let Ok(n) = value.require(Int) {
    if n > 9007199254740991 or n < -9007199254740991 { return decimal(n.float())? }
  }
  if let Ok(n) = value.require(Float) { return decimal(n)? }
  json.encode(value)
}
