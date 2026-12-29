##! Decode one archive page. Status 4 reserves the SDK for JSON outside XSH's codec limits.

use lists
use timeline

let data = json.decode(io.stdin_text()?)
if data is Err(_) { exit 4 }
if args == ["folders"] {
  print (json.encode(lists.folders(data?))?)
} else if args.len() == 2 and args[0] == "users" {
  print (json.encode(lists.users(data?, args[1]))?)
} else if args.len() == 2 and args[0] == "bookmarks" {
  print (json.encode(timeline.bookmarks(data?, args[1]))?)
} else if args.len() == 2 and args[0] == "likes" {
  print (json.encode(timeline.user_page(data?, args[1]))?)
} else {
  eprint "Usage: decode.xsh folders | (users|bookmarks|likes) OBSERVED_AT"
  exit 2
}
