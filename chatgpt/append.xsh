##! Append one complete JSONL record before acknowledging the next fetch.

use history
use store

proc write_records(path: Path) -> Result[Unit, Error] {
  var count = 0
  while true {
    let size = io.stdin_line()?
    if size == "" { break }
    var remaining = size.parse_int()?
    if remaining <= 0 { fail "Invalid conversation record size." }
    var chunks: List[Bytes] = []
    while remaining > 0 {
      let chunk = io.stdin_read(if remaining > 65536 { 65536 } else { remaining })?
      if chunk.len() == 0 { fail "Incomplete conversation record." }
      chunks += [chunk]
      remaining -= chunk.len()
    }
    let parts = bytes.concat(chunks).utf8()?.split("\n")
    if parts.len() != 2 { fail "Expected listing metadata and one conversation body." }
    let chat = json.decode(parts[0])?.require(history.Chat)?
    store.append(path, history.encode_record(chat, parts[1])?)
    count += 1
    print $count
    io.flush_stdout()
  }
  Ok(())
}

if args.len() != 1 { eprint "Usage: append.xsh RECORDS.jsonl"; exit 2 }
if let Err(e) = write_records(fp"{args[0]}") {
  eprint (e.message)
  exit 1
}
