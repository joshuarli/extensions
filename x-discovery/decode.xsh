##! Decode saved timeline data. Status 4 reserves the SDK for JSON outside XSH's codec limits.

use home
use profile

if args.len() not in [1, 3] { eprint "Usage: decode.xsh OBSERVED_AT [AUTHOR_ID HANDLE]"; exit 2 }
let data = json.decode(io.stdin_text()?)
if data is Err(_) { exit 4 }
let page = if args.len() == 1 { home.parse(data?, args[0]) } else { profile.parse(data?, args[0], args[1], args[2]) }
print (json.encode(page)?)
