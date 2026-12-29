##! Decode listing metadata. The SDK handles unsupported inputs and reports malformed rows.

use listing

if args.len() != 1 { eprint "Usage: page.xsh OFFSET"; exit 2 }
let offset = args[0].parse_int()?
guard let data = json.decode(io.stdin_text()?) else { exit 4 }
guard let page = listing.decode(data, offset) else { exit 4 }
let items = [{...item.chat, archived: item.archived} for item in page.items]
print (json.encode({items, total: page.total, nextOffset: page.nextOffset})?)
