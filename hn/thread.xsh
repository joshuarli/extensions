##! Validate and traverse the public Hacker News item graph.

## Display values and whether optional graph keys were present in the API response.
export type Fields = {by: Str?, title: Str?, text: Str?, url: Str?, time: Int?, score: Int?, descendants: Int?, has_kids: Bool, has_parts: Bool, has_deleted: Bool, has_dead: Bool}
## A public API item used by the traversal.
export type Item = {id: Int, kind: Kind?, parent: Int?, poll: Int?, kids: List[Int], parts: List[Int], deleted: Bool, dead: Bool, fields: Fields}
## The public item categories.
export enum Kind: Str { Story = "story", Job = "job", Poll = "poll", Comment = "comment", PollOption = "pollopt" }
## A thread in breadth-first API order.
export type Thread = {requested_id: Int, root_id: Int, items: List[Item]}
## Invalid item graph.
export error GraphError = Invalid

type Edge = {id: Int, parent: Int, kind: Kind}
type Loaded = {item: Item, cache: Map[Item]}
type Pending = {seen: Map[Bool], queue: List[Edge]}

pure tombstone(item: Item) -> Bool { item.deleted or item.dead }
pure valid_id(id: Int) -> Bool { id > 0 and id <= 9007199254740991 }

proc get(id: Int, prior: Map[Item], deadline: Int, load: proc(ids: List[Int], deadline: Int) -> Result[List[Item], Error]) -> Result[Loaded, Error] {
  return Err(GraphError.Invalid(f"Invalid HN item ID: {id}.")) unless valid_id(id)
  let key = f"{id}"
  return Loaded(item: prior[key], cache: prior) when key in prior
  let batch = load([id], deadline)?
  return Err(GraphError.Invalid("Incomplete HN response.")) when batch.len() != 1
  let item = batch[0]

  if item.id != id { return Err(GraphError.Invalid(f"HN returned the wrong item for {id}.")) }
  var cache = prior
  cache[key] = item
  Loaded(item:, cache:)
}

proc enqueue(item: Item, kind: Kind?, pending: Pending) -> Result[Pending, Error] {
  var seen = pending.seen
  var queue = pending.queue
  if !item.parts.is_empty() and kind != .Poll { return Err(GraphError.Invalid(f"Unexpected poll options on {item.id}.")) }
  if kind == .PollOption and !item.kids.is_empty() { return Err(GraphError.Invalid(f"Unexpected replies on poll option {item.id}.")) }
  for child in item.parts {
    if !valid_id(child) or f"{child}" in seen { return Err(GraphError.Invalid(f"Invalid or repeated HN child {child}.")) }
    if seen.len() >= 10000 { return Err(GraphError.Invalid("HN thread exceeds 10000 items.")) }
    seen[f"{child}"] = true
    queue += [Edge(id: child, parent: item.id, kind: .PollOption)]
  }
  for child in item.kids {
    if !valid_id(child) or f"{child}" in seen { return Err(GraphError.Invalid(f"Invalid or repeated HN child {child}.")) }
    if seen.len() >= 10000 { return Err(GraphError.Invalid("HN thread exceeds 10000 items.")) }
    seen[f"{child}"] = true
    queue += [Edge(id: child, parent: item.id, kind: .Comment)]
  }
  Pending(seen:, queue:)
}

## Resolve the requested item and validate every edge before returning a thread.
export proc collect(requested_id: Int, load: proc(ids: List[Int], deadline: Int) -> Result[List[Item], Error]) -> Result[Thread, Error] {
  let deadline = time.monotonic()? + 120000000000
  var cache: Map[Item] = {}
  let first = get(requested_id, cache, deadline, load)?
  cache = first.cache
  var root = first.item
  var ancestors: Map[Bool] = { [f"{root.id}"]: true }
  while root.kind == .Comment or root.kind == .PollOption or (root.kind == null and tombstone(root) and (root.parent != null or root.poll != null)) {
    let parent = if root.kind == .Comment { root.parent } else if root.kind == .PollOption { root.poll } else if root.parent == null { root.poll } else if root.poll == null { root.parent } else { null }
    if parent == null { return Err(GraphError.Invalid(f"Cannot resolve the thread containing {requested_id}.")) }
    let parent_id = parent?
    if f"{parent_id}" in ancestors or ancestors.len() >= 10000 { return Err(GraphError.Invalid(f"Cannot resolve the thread containing {requested_id}.")) }
    let loaded = get(parent_id, cache, deadline, load)?
    cache = loaded.cache
    root = loaded.item
    ancestors[f"{root.id}"] = true
  }
  if root.kind != .Story and root.kind != .Job and root.kind != .Poll { return Err(GraphError.Invalid(f"Item {root.id} is not an HN submission.")) }
  var items = [root]
  let seen: Map[Bool] = { [f"{root.id}"]: true }
  var pending = enqueue(root, root.kind, Pending(seen:, queue: []))?
  var offset = 0
  while offset < pending.queue.len() {
    let end = if offset + 8 < pending.queue.len() { offset + 8 } else { pending.queue.len() }
    let batch = pending.queue[offset..end]
    let ids = [edge.id for edge in batch if f"{edge.id}" not in cache]
    if !ids.is_empty() {
      let loaded = load(ids, deadline)?
      return Err(GraphError.Invalid("Incomplete HN response.")) when loaded.len() != ids.len()
      for item in loaded { cache[f"{item.id}"] = item }
    }
    for edge in batch {
      if f"{edge.id}" not in cache { return Err(GraphError.Invalid(f"HN returned the wrong item for {edge.id}.")) }
      let item = cache[f"{edge.id}"]
      let parent = if edge.kind == .Comment { item.parent } else { item.poll }
      if (item.kind != edge.kind and !(tombstone(item) and item.kind == null)) or (parent != edge.parent and !(tombstone(item) and parent == null)) {
        return Err(GraphError.Invalid(f"HN item {item.id} does not belong to {edge.parent}."))
      }
      items += [item]
      pending = enqueue(item, edge.kind, pending)?
    }
    offset = end

  }
  if f"{requested_id}" not in pending.seen { return Err(GraphError.Invalid(f"Requested item {requested_id} is no longer in the thread.")) }
  Thread(requested_id:, root_id: root.id, items:)
}
