use history
use listing

pure empty() -> history.Listing {
  history.Listing(chats: [], pages: 0, enumerated: false)
}

test normalizes_saved_pages_and_selects_past_known_chats {
  let a = {id: "a", title: null, create_time: 0.0005, update_time: "2026-11-19T12:00:00.123456Z", is_archived: false}
  let first = listing.add(empty(), {items: [a], total: 2}, false)?
  assert !first.enumerated
  assert first.chats[0].title == ""
  assert first.chats[0].createdMs == 1
  assert first.chats[0].updatedMs == 1795089600123
  let manifest = history.Manifest(entries: [history.Entry(id: "a", title: "", createdMs: 1, updatedMs: 1795089600123, url: "https://chatgpt.com/c/a", file: "a.md", sha256: "digest", media: [])])
  let b = {id: "b", title: "new", create_time: null, update_time: "2026-11-19T17:30:00.123+05:30", is_archived: false}
  let second = listing.add(first, {items: [b], total: 2.0}, false)?
  assert second.enumerated
  assert second.pages == 2
  assert second.chats[1].updatedMs == first.chats[0].updatedMs
  let window = history.Window(field: history.Updated, since: null, until: null)
  let selected = history.select_chats(history.index_of(manifest), second.chats, window, null)?
  assert [second.chats[pick.index] for pick in selected.todo] == [second.chats[1]]
  assert selected.skipped == 1
  assert listing.add(second, {items: [], total: 2}, false) is Err(_)
  let stopped = listing.add(first, {items: [b], total: 2}, true)?
  assert !stopped.enumerated
  assert stopped.chats == second.chats
  assert listing.add(first, {items: [], total: 5}, false)?.enumerated
  assert listing.timestamp("2024-01-01")? == 1704067200000
}

test malformed_page_reports_position_without_content {
  let first = listing.add(empty(), {items: [{id: "a", title: null, create_time: 1, update_time: 2, is_archived: true}], total: 3}, false)?
  assert listing.add(first, {items: [], total: "3"}, false) is Err(_)
  let broken: List[Any] = [
    {id: "private", title: null, update_time: 3, is_archived: true},
    {id: "private", title: null, create_time: "invalid", update_time: null, is_archived: true},
    {id: "private", title: null, create_time: null, update_time: 1, is_archived: "true"},
  ]
  for row in broken {
    if let Err(e) = listing.add(first, {items: [row], total: 3}, false) {
      assert e.message == "Malformed conversation row at index 0 in page at offset 1"
    } else { fail "Accepted malformed row" }
  }
}

test continuation_uses_the_page_length_and_total {
  let item = {id: "x", title: "title", create_time: -0.0015, update_time: 0.0004999999999999999, is_archived: true}
  let page = listing.decode({items: [item], total: 12}, 10)?
  assert page.nextOffset == 11
  assert page.items[0].archived
  assert page.items[0].chat.createdMs == -1
  assert page.items[0].chat.updatedMs == 0
  assert listing.decode({items: [item], total: 12}, 11)?.nextOffset == null
  assert listing.decode({items: [], total: 12}, 10)?.nextOffset == null
}
