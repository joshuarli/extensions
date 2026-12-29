##! Request one selected body at a time and acknowledge only completed appends.

use history
use store

type Input = {chats: List[history.Chat], window: history.Window, limit: Int?}

proc frame() -> Result[Str, Error] {
  let size = io.stdin_line()?
  if size == "" { fail "Incomplete conversation record." }
  var remaining = size.parse_int()?
  if remaining < 0 { fail "Invalid conversation record size." }
  if remaining == 0 { return "" }
  var chunks: List[Bytes] = []
  while remaining > 0 {
    let chunk = io.stdin_read(if remaining > 65536 { 65536 } else { remaining })?
    if chunk.len() == 0 { fail "Incomplete conversation record." }
    chunks += [chunk]
    remaining -= chunk.len()
  }
  bytes.concat(chunks).utf8()
}

proc write_records(path: Path) -> Result[Unit, Error] {
  let input = json.decode(frame()?)?.require(Input)?
  let saved = history.scan(path)?.by_id
  let selection = history.select_chats(saved, input.chats, input.window, input.limit)?
  let total = selection.todo.len()
  var written = 0
  var refreshed = 0
  for pick in selection.todo {
    print (json.encode({index: pick.index, total, written})?)
    io.flush_stdout()
    let body = frame()?
    if body == "" { break }
    store.append(path, history.encode_record(input.chats[pick.index], body)?)
    written += 1
    if pick.refresh { refreshed += 1 }
  }
  print (json.encode({total, written, refreshed, skipped: selection.skipped})?)
  Ok(())
}

if args.len() != 1 { eprint "Usage: append.xsh RECORDS.jsonl"; exit 2 }
if let Err(e) = write_records(fp"{args[0]}") {
  eprint (e.message)
  exit 1
}
