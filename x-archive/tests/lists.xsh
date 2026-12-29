use lists

test folders_fail_as_a_unit {
  let slice = {items: [{id: "ok", name: "Saved"}, {id: "broken"}], slice_info: {next_cursor: "next"}}
  let page = lists.folders({data: {viewer: {user_results: {result: {bookmark_collections_slice: slice}}}}})
  assert page["valid"] == false
  assert page["folders"] == []
  assert page["nextCursor"] == null
}

test unsupported_entries_do_not_hide_the_cursor {
  let cursor = {content: {entryType: "TimelineTimelineCursor", cursorType: "Bottom", value: "next"}}
  let entries: List[Any] = [null, cursor]
  let instructions = [{type: "TimelineAddEntries", entries}]
  let page = lists.users({data: {user: {result: {timeline: {timeline: {instructions}}}}}}, "now")
  assert page["valid"] == true
  assert page["unsupported"] == 1
  assert page["nextCursor"] == "next"
}
