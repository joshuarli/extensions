##! Decode saved timeline data. Status 4 reserves the SDK for JSON outside XSH's codec limits.

use home

if args.len() != 1 { eprint "Usage: decode.xsh OBSERVED_AT"; exit 2 }
let data = json.decode(io.stdin_text()?)
if data is Err(_) { exit 4 }
print (json.encode(home.parse(data?, args[0]))?)
