use listing

let forms = json.decode(io.stdin_line()?.trim())?.require(List[Str])?
var out: List[Any] = []
for form in forms {
  out += [match listing.timestamp(form) {
    Ok(ms) => ms
    Err(_) => null
  }]
}
print json.encode(out)?
