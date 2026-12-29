##! Observe one operation's live request shape and derive its recipe.

use browser
use collation
use interruption
use model

## HTTP methods captured for GraphQL observations.
export enum Method: Str { Get = "GET", Post = "POST" }
## One recorded exchange summary.
export type Observation = {label: Str, method: Method, path: Str, values: Map[Any], responseKeys: List[Str], headers: Map[Str], continuationOf: Str?}
## The derived operation recipe.
export type Recipe = {operation: Str, semantic_name: Str, description: Str, method: Method, path: Str, caller_inputs: List[Str], response_dependencies: List[Str], captured_config: List[Str], session_material: List[Str], app_generated: List[Str], observation_recipe: List[Str], verification_cases: List[Str], fixtures: List[Str]}

type PageSpec = {url: Str?, label: Str, scroll: Bool, reuse: Bool}

pure pages_for(operation: Str) -> List[PageSpec] {
  match operation {
    "HomeTimeline" => [
      PageSpec(url: "home", label: "initial", scroll: true, reuse: false),
      PageSpec(url: null, label: "continuation", scroll: false, reuse: true),
      PageSpec(url: "home", label: "fresh-run", scroll: false, reuse: false),
    ]
    "Following" => [
      PageSpec(url: "i/user/{userId}/following", label: "initial", scroll: true, reuse: false),
      PageSpec(url: null, label: "continuation", scroll: false, reuse: true),
      PageSpec(url: "i/user/{userId}/following", label: "fresh-run", scroll: false, reuse: false),
    ]
    "Followers" => [
      PageSpec(url: "i/user/{userId}/followers", label: "initial", scroll: true, reuse: false),
      PageSpec(url: null, label: "continuation", scroll: false, reuse: true),
      PageSpec(url: "i/user/{userId}/followers", label: "fresh-run", scroll: false, reuse: false),
    ]
    else => []
  }
}

pure semantic_name(operation: Str) -> Str {
  match operation {
    "HomeTimeline" => "home.page"
    "Following" => "social.following"
    "Followers" => "social.followers"
    else => operation
  }
}

proc is_stopped(signals: SqliteDb) -> Result[Bool, Error] {
  match interruption.stopped(signals)? {
    null => false
    else => true
  }
}

proc write_json(path: Path, value: Any) -> Result[Unit, Error] {
  let text = json.encode(value, pretty: true)? + "\n"
  let temporary = path.parent() / f".{path.name}.tmp-{process.current_pid()?}"
  temporary.write(text, mode: 0o600)?
  temporary.rename(to: path)?
  Ok(())
}

proc persist(out_dir: Path, operation: Str, observations: List[Observation]) -> Result[Unit, Error] {
  let dir = out_dir / "observations"
  dir.mkdir(parents: true)?
  var rows: List[Any] = []
  for item in observations {
    var row: Map[Any] = {label: item.label, method: item.method, path: item.path, values: item.values, responseKeys: item.responseKeys, headers: item.headers}
    if let parent = item.continuationOf { row["continuationOf"] = parent }
    rows += [row]
  }
  write_json(dir / f"{operation}.json", rows)
}

pure sorted(values: List[Str]) -> List[Str] {
  var out: List[Str] = []
  for value in values {
    var at = out.len()
    var placed = false
    for i, existing in out {
      if !placed {
        match collation.compare(value, existing) {
          Ok(-1) => { at = i; placed = true }
          else => ()
        }
      }
    }
    out = out[..at] + [value] + out[at..]
  }
  out
}

pure signed(key: Str, value: Any) -> Bool {
  if rx"(?:^|_)(?:ts|timestamp|sig|signature|hmac|nonce)$".matches(key) == false { return false }
  match value.require(Str) {
    Ok(found) => rx"^\d{10,13}$".matches(found) or rx"^[A-Fa-f0-9]{16,}$".matches(found)
    Err(_) => false
  }
}

pure response_has(observations: List[Observation], needle: Str?) -> Bool {
  if let text = needle {
    for entry in observations {
      if text in entry.responseKeys { return true }
    }
  }
  false
}

pure keys_of_str(values: Map[Str]) -> List[Str] {
  var out: List[Str] = []
  for key in values.keys() { out += [key] }
  out
}

pure keys_of(values: Map[Any]) -> List[Str] {
  var out: List[Str] = []
  for key in values.keys() { out += [key] }
  out
}

## Classify observation values into a recipe.
export proc derive_recipe(operation: Str, observations: List[Observation]) -> Result[Recipe, Error] {
  if observations.is_empty() { fail "A recipe needs at least one observation." }
  var keys: List[Str] = []
  for entry in observations {
    for key in keys_of(entry.values) {
      if key not in keys { keys += [key] }
    }
  }
  keys = sorted(keys)
  var caller: List[Str] = []
  var dependencies: List[Str] = []
  var captured: List[Str] = []
  var generated: List[Str] = []
  for key in keys {
    var first: Any = null
    var distinct: List[Str] = []
    for entry in observations {
      let value = json.get(entry.values, [key], null)
      if entry == observations[0] { first = value }
      let encoded = json.encode(value)?
      if encoded not in distinct { distinct += [encoded] }
    }
    if signed(key, first) {
      generated += [key]
    } else if key == "features" or key == "fieldToggles" {
      captured += [key]
    } else if key == "cursor" or response_has(observations, first.require(Str) ?? null) {
      dependencies += [key]
    } else if key in ["userId", "screenName", "feed", "count", "lang"] {
      caller += [key]
    } else if distinct.len() > 1 {
      generated += [key]
    } else {
      captured += [key]
    }
  }
  var materials: List[Str] = []
  for entry in observations {
    for name in keys_of_str(entry.headers) {
      let lowered = name.lower()
      if lowered in ["authorization", "x-csrf-token", "cookie", "x-client-transaction-id"] and lowered not in materials {
        materials += [lowered]
      }
    }
  }
  let first = observations[0]
  Recipe(
    operation:,
    semantic_name: semantic_name(operation),
    description: f"Descriptive request recipe derived from {observations.len()} browser observations. Caller inputs are explicit; continuation values must come from the previous response; session material comes from the live browser. This JSON is documentation and a fixture, not an executable client; the handwritten client refreshes captured home operations when X rejects them.",
    method: first.method,
    path: first.path,
    caller_inputs: caller,
    response_dependencies: dependencies,
    captured_config: captured,
    session_material: sorted(materials),
    app_generated: generated,
    observation_recipe: [entry.label for entry in observations],
    verification_cases: [
      "identity: returned tweet ids match the response observed in the browser",
      "attribution: author id and handle come from the tweet's user result",
      "links: expanded URL entities are preserved",
      "continuation: a second page uses a cursor from the first response",
      "auth failure: a 401 or 403 stops the run without saving an empty page",
      "rate limit: a 429 is retried with backoff",
      "unknown shape: a post-bearing module fails the page instead of dropping posts",
    ],
    fixtures: [],
  )
}

proc walk(value: Any, found: List[Str]) -> Result[List[Str], Error] {
  var out = found
  for row in value.require(List[Any]) ?? [] { out = walk(row, out)? }
  match value.require(Map[Any]) {
    Ok(found_map) => {
      let map = found_map ?? {}
      let cursor_type = model.text(value, ["cursorType"])
      let cursor_value = model.text(value, ["value"])
      if cursor_type != null and cursor_value != null and cursor_value not in out { out += [cursor_value] }
      let entry_id = model.text(value, ["entryId"]) ?? ""
      let content_value = model.text(value, ["content", "value"])
      if entry_id.starts_with("cursor-") and content_value != null and content_value not in out { out += [content_value] }
      for key in keys_of(map) { out = walk(json.get(value, [key], null), out)? }
    }
    Err(_) => ()
  }
  out
}

proc cursors_in(body: Any) -> Result[List[Str], Error] {
  walk(body, [])
}

type Query = {method: Method, values: Map[Any]}

proc variables_from(text: Str) -> Map[Any] {
  let parsed = json.decode(text) ?? null
  parsed.require(Map[Any]) ?? {}
}

proc query_variables(captured: browser.Captured) -> Query {
  let method: Method = if captured.request_body == null { .Get } else { .Post }
  if let body = captured.request_body {
    let fields = variables_from(body)
    if !fields.is_empty() {
      var values = json.get(fields, ["variables"], null).require(Map[Any]) ?? {}
      for key in fields.keys() { values[key] = fields[key] }
      return Query(method:, values:)
    }
  }
  let parts = captured.url.split("?")
  if parts.len() > 1 {
    for field in parts[1].split("&") {
      if field.starts_with("variables=") {
        let raw = field[10..].replace("+", with: " ").percent_decode() ?? ""
        return Query(method:, values: variables_from(raw))
      }
    }
  }
  Query(method:, values: {})
}

proc exchange_of(operation: Str, captured: browser.Captured) -> Result[Exchange, Error] {
  let query = query_variables(captured)
  let url = captured.url
  let body = json.decode(captured.body) ?? null
  let shape = if json.get(body, ["data"], null) != null { json.get(body, ["data"], null) } else { body }
  var response_keys: List[Str] = []
  if shape.require(Map[Any]) is Ok(_) { response_keys = keys_of(shape.require(Map[Any])?) }
  var headers: Map[Str] = {}
  for name in keys_of_str(captured.headers) { headers[name] = "<present>" }
  Exchange(exchange: Observation(label: "", method: query.method, path: "/" + url.split("?")[0].split("/")[3..].join("/"), values: query.values, responseKeys: response_keys, headers:, continuationOf: null), cursors: cursors_in(body)?)
}

type Exchange = {exchange: Observation, cursors: List[Str]}
type Observed = {observations: Int, recipePath: Str}

## Observe one operation on live pages and write its recipe.
export proc observe(tab: browser.Tab, operation: Str, account_id: Str, out_dir: Path, signals: SqliteDb) -> Result[Observed, Error] {
  let specs = pages_for(operation)
  if specs.is_empty() { fail "No observation recipe for " + operation + "." }
  var observations: List[Observation] = []
  var failure: Error? = null
  match observe_steps(tab, operation, account_id, specs, signals, observations) {
    Ok(found) => observations = found
    Err(e) => failure = e
  }
  let _ = persist(out_dir, operation, observations)
  if let found = failure { return Err(found) }
  if observations.is_empty() { fail "X did not emit " + operation + " during observation." }
  let recipe = derive_recipe(operation, observations)?
  let recipes = out_dir / "recipes"
  recipes.mkdir(parents: true)?
  let recipe_path = recipes / f"{operation}.json"
  write_json(recipe_path, recipe)?
  Observed(observations: observations.len(), recipePath: recipe_path.display())
}

proc observe_steps(tab: browser.Tab, operation: Str, account_id: Str, specs: List[PageSpec], signals: SqliteDb, initial: List[Observation]) -> Result[List[Observation], Error] {
  var observations = initial
  var consumed_cursors: List[Str] = []
  for spec in specs {
    if is_stopped(signals)? { fail "Interrupted while observing " + operation + "." }
    if !spec.reuse {
      consumed_cursors = []
      let place = (spec.url ?? "").replace("{userId}", with: account_id)
      browser.visit(tab, place, [operation])?
      if spec.scroll {
        browser.rest(tab, 3000)?
        browser.scroll(tab)?
        browser.rest(tab, 2500)?
      }
    }
    var selected: Exchange? = null
    var waited = 0
    while selected == null and waited < 30 {
      match browser.next_capture(tab, operation)? {
        null => {
          waited += 1
          browser.rest(tab, 500)?
        }
        found => {
          let capture = found ?? browser.Captured(url: "", status: 0, body: "", headers: {}, request_body: null)
          let decoded = exchange_of(operation, capture)?
          if spec.reuse {
            var matches = false
            let wanted = model.text(decoded.exchange.values, ["cursor"])
            if let needed = wanted {
              if needed in consumed_cursors { matches = true }
            }
            if matches { selected = decoded }
          } else {
            selected = decoded
          }
        }
      }
    }
    if let found = selected {
      consumed_cursors += found.cursors
      var exchange = found.exchange
      exchange = Observation(label: spec.label, method: exchange.method, path: exchange.path, values: exchange.values, responseKeys: exchange.responseKeys, headers: exchange.headers, continuationOf: if spec.reuse { "initial" } else { null })
      observations += [exchange]
    } else {
      fail "Incomplete observation: no " + operation + " request on " + spec.label + (if spec.reuse { " used a cursor from the preceding response. Pagination was not observed." } else { "." })
    }
  }
  observations
}
