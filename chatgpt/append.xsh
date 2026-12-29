##! Append one complete JSONL record before acknowledging the next fetch.

use record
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
    let line = bytes.concat(chunks).utf8()?
    if "\n" in line or "\r" in line or record.decode(line) == null { fail "Invalid conversation record." }
    store.append(path, line)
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
