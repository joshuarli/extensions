##! Stage one public media file at a time for the bookmarks and likes publisher.

use transfer

if args.len() != 3 { eprint "Usage: download.xsh STAGING SLOT LIMIT"; exit 2 }
let folder = fp"{args[0]}"
let slot = f"{args[1].parse_int()?}"
let limit = args[2].parse_int()?
while true {
  let line = io.stdin_line()?
  if line == "" { break }
  let url = json.decode(line)?.require(Str)?
  let task = transfer.Task(name: slot, filename: slot, url:, folder:, limit:, source: transfer.Collection)
  print (json.encode(transfer.save(task)?)?)
  io.flush_stdout()
}
