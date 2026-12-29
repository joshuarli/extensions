use client
use render
use thread

const EMPTY = thread.Fields(by: null, title: null, text: null, url: null, time: null, score: null, descendants: null, has_kids: false, has_parts: false, has_deleted: false, has_dead: false)

type Observation = {root: Int, ids: List[Int]}

proc fixture(id: Int) -> Result[thread.Item, Error] {
  let rows = json.decode(p"fixtures/thread.json".read_text()?)?.require(List[Map[Any]])?
  for item in rows {
    return client.decode(item, id)? when item["id"] == id
  }
  fail "missing item"
}

proc repeated(id: Int) -> Result[thread.Item, Error] {
  thread.Item(id:, kind: .Story, parent: null, poll: null, kids: [id], parts: [], deleted: false, dead: false, fields: EMPTY)
}

proc wrong_parent(id: Int) -> Result[thread.Item, Error] {
  if id == 1 { return thread.Item(id: 1, kind: .Story, parent: null, poll: null, kids: [2], parts: [], deleted: false, dead: false, fields: EMPTY) }
  thread.Item(id: 2, kind: .Comment, parent: 9, poll: null, kids: [], parts: [], deleted: false, dead: false, fields: EMPTY)
}

proc poll(id: Int) -> Result[thread.Item, Error] {
  match id {
    1 => thread.Item(id: 1, kind: .Poll, parent: null, poll: null, kids: [3], parts: [2], deleted: false, dead: false, fields: EMPTY)
    2 => thread.Item(id: 2, kind: .PollOption, parent: null, poll: 1, kids: [], parts: [], deleted: false, dead: false, fields: EMPTY)
    3 => thread.Item(id: 3, kind: null, parent: null, poll: null, kids: [], parts: [], deleted: true, dead: false, fields: EMPTY)
    else => { fail "missing item" }
  }
}

proc cycle(id: Int) -> Result[thread.Item, Error] {
  let parent = if id == 2 { 3 } else { 2 }
  thread.Item(id:, kind: .Comment, parent:, poll: null, kids: [], parts: [], deleted: false, dead: false, fields: EMPTY)
}

proc disconnected(id: Int) -> Result[thread.Item, Error] {
  if id == 1 { return thread.Item(id: 1, kind: .Story, parent: null, poll: null, kids: [], parts: [], deleted: false, dead: false, fields: EMPTY) }
  thread.Item(id: 2, kind: .Comment, parent: 1, poll: null, kids: [], parts: [], deleted: false, dead: false, fields: EMPTY)
}

proc fixture_batch(ids: List[Int], deadline: Int) -> Result[List[thread.Item], Error] { assert deadline > time.monotonic()?; [fixture(id)? for id in ids] }
proc repeated_batch(ids: List[Int], deadline: Int) -> Result[List[thread.Item], Error] { assert deadline > time.monotonic()?; [repeated(id)? for id in ids] }
proc wrong_parent_batch(ids: List[Int], deadline: Int) -> Result[List[thread.Item], Error] { assert deadline > time.monotonic()?; [wrong_parent(id)? for id in ids] }
proc cycle_batch(ids: List[Int], deadline: Int) -> Result[List[thread.Item], Error] { assert deadline > time.monotonic()?; [cycle(id)? for id in ids] }
proc disconnected_batch(ids: List[Int], deadline: Int) -> Result[List[thread.Item], Error] { assert deadline > time.monotonic()?; [disconnected(id)? for id in ids] }
proc poll_batch(ids: List[Int], deadline: Int) -> Result[List[thread.Item], Error] { assert deadline > time.monotonic()?; [poll(id)? for id in ids] }

test resolves_and_traverses_ranked_items { |ctx|
  let archive = thread.collect(5, fixture_batch)?
  assert archive.root_id == 1
  assert [item.id for item in archive.items] == [1, 3, 2, 4, 5]
  let dir = test.temp_dir(ctx, name: "reference")?
  let page = dir / "page.html"
  let data = dir / "thread.json"
  let captured = "2026-01-01T00:00:00.000Z"
  page.write(render.render_thread(archive, captured, false)?)
  data.write(render.render_thread(archive, captured, true)?)
  let reference = run.text node fixtures/reference.mjs $page $data
  let observed = json.decode(reference)?.require(Observation)?
  assert archive.root_id == observed.root
  assert [item.id for item in archive.items] == observed.ids
}

test rejects_repeated_and_inconsistent_edges {
  assert thread.collect(1, repeated_batch) is Err(_)
  assert thread.collect(1, wrong_parent_batch) is Err(_)
  assert thread.collect(2, cycle_batch) is Err(_)
  assert thread.collect(2, disconnected_batch) is Err(_)
}

test accepts_poll_options_and_tombstones {
  let archive = thread.collect(2, poll_batch)?
  assert [item.id for item in archive.items] == [1, 2, 3]
}
