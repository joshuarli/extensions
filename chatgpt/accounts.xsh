##! Read saved account IDs before a new archive run creates any files.

use fsutil
use record

proc accounts(root: Path) -> Result[List[Str], Error] {
  if !root.exists()? { return [] }
  var ids: List[Str] = []
  for entry in fs.children(root, ordered: true)? {
    continue when entry.kind != "dir" or !entry.name.starts_with("chatgpt-")
    continue when rx"^chatgpt-[0-9]{4}-[0-9]{2}-[0-9]{2}$".matches(entry.name)
    let path = entry.path / "manifest.json"
    guard let raw = fsutil.read_text_or_null(path)? else { continue }
    let value = record.decode_json(raw) ?? null
    if value.require(List[Any]) is Ok(_) { continue }
    guard let fields = value.require(Map[Any]) else { fail f"The archive manifest at {path} is unreadable." }
    let id = json.get(fields, ["accountId"], null).require(Str) ?? ""
    if id != "" and id not in ids { ids += [id] }
  }
  ids
}

if args.len() != 1 { eprint "Usage: accounts.xsh ROOT"; exit 2 }
match accounts(fp"{args[0]}") {
  Ok(ids) => print (json.encode(ids)?)
  Err(e) => { eprint (e.message); exit 1 }
}
