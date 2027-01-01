##! Call YouTube's public InnerTube endpoints.

## Post one InnerTube request and decode its JSON answer.
export proc post(endpoint: Str, payload: Any, fields: Map[Str], timeout: Duration) -> Result[Any, Error] {
  var all = fields
  all["Content-Type"] = "application/json"
  let response = net.request({method: "POST", url: f"https://www.youtube.com/youtubei/v1/{endpoint}?prettyPrint=false", body: bytes.from_text(json.encode(payload)?), headers: [{name: key, value: all[key]} for key in all.keys()], timeout, redirects: 0})?
  guard !response.truncated and response.status >= 200 and response.status < 300 else { fail "YouTube rejected the request." }
  json.decode(response.body.decode_lossy())
}

## Collect every value stored under a key, in document order.
export pure find_all(value: Any, name: Str) -> List[Any] {
  var found: List[Any] = []
  if let Ok(rows) = value.require(List[Any]) {
    for row in rows { found += find_all(row, name) }
  } else if let Ok(object) = value.require(Map[Any]) {
    for {key, value: child} in object {
      if key == name { found += [child] } else { found += find_all(child, name) }
    }
  }
  found
}

## Read text at a JSON path.
export pure text(value: Any, path_: List[Any]) -> Str? { json.get(value, path_, null).require(Str) ?? null }
