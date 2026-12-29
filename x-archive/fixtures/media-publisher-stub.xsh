##! Stub publisher: two slots, fabricated download details.

let names = json.decode(io.stdin_line()?)?.require(List[Str])?
let total = names.len()
var cursor = if total < 2 { total } else { 2 }
var assigned: List[Int] = []
for i in range(cursor) { assigned += [i] }
print (json.encode({slots: assigned, total})?)
io.flush_stdout()
var downloaded = 0
var details: List[Any] = []
while true {
  let line = io.stdin_line()?
  if line == "" { break }
  let got = json.decode(line)?.require(Map[Any])?
  let slot_text = match json.get(got, ["name"], null).require(Str) { Ok(found) => found ?? "0", Err(_) => "0" }
  let slot = slot_text.parse_int() ?? 0
  downloaded += 1
  details += [{filename: names[assigned[slot]], bytes: 1, sha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}]
  var next: Int? = null
  if cursor < total {
    next = cursor
    assigned[slot] = cursor
    cursor += 1
  }
  print (json.encode({slot, next, progress: {total, downloaded, failed: 0, skipped: 0}})?)
  io.flush_stdout()
}
print (json.encode({total, downloaded, failed: [], skipped: [], downloadedDetails: details})?)
io.flush_stdout()
