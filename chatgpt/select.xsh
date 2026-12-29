use history
use store

type Input = {chats: List[history.Chat], window: history.Window, limit: Int?}

if args.len() != 1 { eprint "Usage: select.xsh RECORDS.jsonl"; exit 2 }
let path = fp"{args[0]}"
let input = json.decode(io.stdin_text()?)?.require(Input)?
let saved = history.scan(path)?.by_id
let selection = history.select_chats(saved, input.chats, input.window, input.limit)?
print (json.encode({todo: selection.todo, skipped: selection.skipped, separator: store.needs_separator(path)?})?)
