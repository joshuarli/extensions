##! Stub transfer worker: every job downloads instantly.

if args.len() != 3 { exit 2 }
let slot = args[1]
while true {
  let line = io.stdin_line()?
  if line == "" { break }
  print (json.encode({name: slot, status: "downloaded", bytes: 1, sha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", error: null})?)
  io.flush_stdout()
}
