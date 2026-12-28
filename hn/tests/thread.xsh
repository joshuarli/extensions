use thread

type Observation = {root: Int, ids: List[Int]}

proc fixture(id: Int) -> Result[thread.Item, Error] {
  let rows = json.decode(p"fixtures/thread.json".read_text()?)?.require(List[thread.Item])?
  for item in rows {
    if item.id == id { return item }
  }
  fail "missing item"
}

proc repeated(id: Int) -> Result[thread.Item, Error] {
  thread.Item(id: id, kind: .Story, parent: null, poll: null, kids: [id], parts: [], deleted: false, dead: false)
}

proc wrong_parent(id: Int) -> Result[thread.Item, Error] {
  if id == 1 { return thread.Item(id: 1, kind: .Story, parent: null, poll: null, kids: [2], parts: [], deleted: false, dead: false) }
  thread.Item(id: 2, kind: .Comment, parent: 9, poll: null, kids: [], parts: [], deleted: false, dead: false)
}

proc poll(id: Int) -> Result[thread.Item, Error] {
  match id {
    1 => thread.Item(id: 1, kind: .Poll, parent: null, poll: null, kids: [3], parts: [2], deleted: false, dead: false)
    2 => thread.Item(id: 2, kind: .PollOption, parent: null, poll: 1, kids: [], parts: [], deleted: false, dead: false)
    3 => thread.Item(id: 3, kind: null, parent: null, poll: null, kids: [], parts: [], deleted: true, dead: false)
    else => { fail "missing item" }
  }
}

proc cycle(id: Int) -> Result[thread.Item, Error] {
  let parent = if id == 2 { 3 } else { 2 }
  thread.Item(id: id, kind: .Comment, parent: parent, poll: null, kids: [], parts: [], deleted: false, dead: false)
}

proc disconnected(id: Int) -> Result[thread.Item, Error] {
  if id == 1 { return thread.Item(id: 1, kind: .Story, parent: null, poll: null, kids: [], parts: [], deleted: false, dead: false) }
  thread.Item(id: 2, kind: .Comment, parent: 1, poll: null, kids: [], parts: [], deleted: false, dead: false)
}

test resolves_and_traverses_ranked_items {
  let archive = thread.collect(5, fixture)?
  assert archive.root_id == 1
  assert [item.id for item in archive.items] == [1, 3, 2, 4, 5]
  let reference = run.text node fixtures/reference.mjs
  let observed = json.decode(reference)?.require(Observation)?
  assert archive.root_id == observed.root
  assert [item.id for item in archive.items] == observed.ids
}

test rejects_repeated_and_inconsistent_edges {
  assert thread.collect(1, repeated) is Err(_)
  assert thread.collect(1, wrong_parent) is Err(_)
  assert thread.collect(2, cycle) is Err(_)
  assert thread.collect(2, disconnected) is Err(_)
}

test accepts_poll_options_and_tombstones {
  let archive = thread.collect(2, poll)?
  assert [item.id for item in archive.items] == [1, 2, 3]
}
