##! Validate and traverse the public Hacker News item graph.

## A public API item used by the traversal.
export type Item = {id: Int, kind: Kind?, parent: Int?, poll: Int?, kids: List[Int], parts: List[Int], deleted: Bool, dead: Bool}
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

proc get(id: Int, prior: Map[Item], load: proc(id: Int) -> Result[Item, Error]) -> Result[Loaded, Error] {
  if !valid_id(id) { return Err(GraphError.Invalid(f"Invalid HN item ID: {id}.")) }
  let key = f"{id}"
  if key in prior { return Loaded(item: prior[key], cache: prior) }
  let item = load(id)?
  if item.id != id { return Err(GraphError.Invalid(f"HN returned the wrong item for {id}.")) }
  var cache = prior
  cache[key] = item
  Loaded(item: item, cache: cache)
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
  Pending(seen: seen, queue: queue)
}

## Resolve the requested item and validate every edge before returning a thread.
export proc collect(requested_id: Int, load: proc(id: Int) -> Result[Item, Error]) -> Result[Thread, Error] {
  var cache: Map[Item] = {}
  let first = get(requested_id, cache, load)?
  cache = first.cache
  var root = first.item
  var ancestors: Map[Bool] = { [f"{root.id}"]: true }
  while root.kind == .Comment or root.kind == .PollOption or (root.kind == null and tombstone(root) and (root.parent != null or root.poll != null)) {
    let parent = if root.kind == .Comment { root.parent } else if root.kind == .PollOption { root.poll } else if root.parent == null { root.poll } else if root.poll == null { root.parent } else { null }
    if parent == null { return Err(GraphError.Invalid(f"Cannot resolve the thread containing {requested_id}.")) }
    let parent_id = parent?
    if f"{parent_id}" in ancestors or ancestors.len() >= 10000 { return Err(GraphError.Invalid(f"Cannot resolve the thread containing {requested_id}.")) }
    let loaded = get(parent_id, cache, load)?
    cache = loaded.cache
    root = loaded.item
    ancestors[f"{root.id}"] = true
  }
  if root.kind != .Story and root.kind != .Job and root.kind != .Poll { return Err(GraphError.Invalid(f"Item {root.id} is not an HN submission.")) }
  var items = [root]
  let seen: Map[Bool] = { [f"{root.id}"]: true }
  var pending = enqueue(root, root.kind, Pending(seen: seen, queue: []))?
  var offset = 0
  while offset < pending.queue.len() {
    let edge = pending.queue[offset]
    let loaded = get(edge.id, cache, load)?
    cache = loaded.cache
    let item = loaded.item
    let parent = if edge.kind == .Comment { item.parent } else { item.poll }
    if (item.kind != edge.kind and !(tombstone(item) and item.kind == null)) or (parent != edge.parent and !(tombstone(item) and parent == null)) {
      return Err(GraphError.Invalid(f"HN item {item.id} does not belong to {edge.parent}."))
    }
    items += [item]
    pending = enqueue(item, edge.kind, pending)?
    offset += 1
  }
  if f"{requested_id}" not in pending.seen { return Err(GraphError.Invalid(f"Requested item {requested_id} is no longer in the thread.")) }
  Thread(requested_id: requested_id, root_id: root.id, items: items)
}
