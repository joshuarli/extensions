##! Overflow-tolerant JSON decoding for archive boundaries.

## JavaScript prints large finite doubles as integer literals up to 1e21.
## Retry overflowing integers as floats without modifying quoted strings or saved bytes.
export pure decode_json(source: Str) -> Result[Any, Error] {
  let parsed = json.decode(source)
  if parsed is Err(CodecError.Overflow) {
    let tokens = rx"""\x22(?:[^\x22\\]|\\.)*\x22|-?[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?"""
    let raw = bytes.from_text(source)
    var pieces: List[Bytes] = []
    var start = 0
    for token in tokens.find(source) {
      continue when !rx"^-?[0-9]{19,}$".matches(token.text)
      pieces += [raw[start..token.end], b".0"]
      start = token.end
    }
    pieces += [raw[start..]]
    return json.decode(bytes.concat(pieces).utf8()?)
  }
  parsed
}

