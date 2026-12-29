##! Decode bookmark folders and social lists before the collector advances its cursor.

use model

## Reject the entire slice when even one folder is malformed.
export pure folders(data: Any) -> Map[Any] {
  let invalid: Map[Any] = {valid: false, folders: [], nextCursor: null}
  let slice = json.get(data, ["data", "viewer", "user_results", "result", "bookmark_collections_slice"], null)
  guard let items = json.get(slice, ["items"], null).require(List[Any]) else { return invalid }
  let cursor = json.get(slice, ["slice_info", "next_cursor"], null)
  if cursor.require(Str?) is Err(_) { return invalid }
  var rows: List[Any] = []
  for item in items {
    let id = model.text(item, ["id"]) ?? model.text(item, ["collection_id"]) ?? ""
    guard let name = model.text(item, ["name"]) else { return invalid }
    if id == "" { return invalid }
    rows += [{id, name}]
  }
  {valid: true, folders: rows, nextCursor: cursor}
}

## Keep duplicates in page order for the collector to reconcile across pages.
export pure users(data: Any, at: Str) -> Map[Any] {
  let instructions = model.items(data, ["data", "user", "result", "timeline", "timeline", "instructions"])
  for instruction in instructions {
    if model.text(instruction, ["type"]) != "TimelineAddEntries" { continue }
    var rows: List[Any] = []
    var unsupported = 0
    var cursor: Str? = null
    for entry in model.items(instruction, ["entries"]) {
      let content = json.get(entry, ["content"], null)
      let kind = model.text(content, ["entryType"])
      if kind == "TimelineTimelineCursor" {
        if model.text(content, ["cursorType"]) == "Bottom" { cursor = model.text(content, ["value"]) }
        continue
      }
      let user = json.get(content, ["itemContent", "user_results", "result"], null)
      let id = model.text(user, ["rest_id"]) ?? ""
      let handle = model.text(user, ["core", "screen_name"]) ?? ""
      if kind != "TimelineTimelineItem" or model.text(user, ["__typename"]) != "User" or id == "" or handle == "" {
        unsupported += 1
        continue
      }
      rows += [{user_id: id, handle, name: model.text(user, ["core", "name"]), observed_at: at}]
    }
    return {valid: true, users: rows, nextCursor: cursor, unsupported}
  }
  {valid: false, users: [], nextCursor: null, unsupported: 0, detail: "User list response has no TimelineAddEntries instruction."}
}
