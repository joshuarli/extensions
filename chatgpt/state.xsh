##! Decode archive scan checkpoints.

## State for one conversation listing.
export type Checkpoint = {complete: Bool, scanned: Float}
## State for both conversation listings.
export type State = {account_id: Str, active: Checkpoint, archived: Checkpoint}

## Create an incomplete checkpoint for an account.
export pure empty(account_id: Str) -> State {
  State(account_id:, active: Checkpoint(complete: false, scanned: 0.0), archived: Checkpoint(complete: false, scanned: 0.0))
}

pure scope(value: Any) -> Checkpoint? {
  guard let complete = json.get(value, ["complete"], null).require(Bool) else { return null }
  let count = json.get(value, ["scanned"], null)
  var scanned = 0.0
  if let Ok(n) = count.require(Int) { scanned = n.float() } else if let Ok(n) = count.require(Float) { scanned = n } else { return null }
  if scanned < 0.0 { return null }
  Checkpoint(complete:, scanned:)
}

## Validate and project an archive checkpoint, or return null.
export pure decode(text: Str) -> State? {
  let decoded = json.decode(text) ?? null
  let value = decoded.require(Map[Any]) ?? {}
  if json.get(value, ["format"], null) != "chatgpt-archive-state" { return null }
  let version = json.get(value, ["version"], null)
  if version != 1 and version != 1.0 { return null }
  guard let account_id = json.get(value, ["accountId"], null).require(Str) else { return null }
  guard let active = scope(json.get(value, ["scopes", "active"], null)) else { return null }
  guard let archived = scope(json.get(value, ["scopes", "archived"], null)) else { return null }
  State(account_id:, active:, archived:)
}

pure number(value: Float) -> Result[Str, Error] {
  let encoded = json.encode(value)?
  if encoded.ends_with(".0") { encoded[0..encoded.count_chars() - 2] } else { encoded }
}

## Encode a checkpoint in the archive state format.
export pure encode(state: State) -> Result[Str, Error] {
  let account = json.encode(state.account_id)?
  let active_complete = json.encode(state.active.complete)?
  let active_scanned = number(state.active.scanned)?
  let archived_complete = json.encode(state.archived.complete)?
  let archived_scanned = number(state.archived.scanned)?
  f"{{\n  \"format\": \"chatgpt-archive-state\",\n  \"version\": 1,\n  \"accountId\": {account},\n  \"scopes\": {{\n    \"active\": {{\n      \"complete\": {active_complete},\n      \"scanned\": {active_scanned}\n    }},\n    \"archived\": {{\n      \"complete\": {archived_complete},\n      \"scanned\": {archived_scanned}\n    }}\n  }}\n}}\n"
}

## Read a checkpoint, rejecting corrupt state and other accounts.
export proc read(file: Path, account_id: Str) -> Result[State, Error] {
  return empty(account_id) if !file.exists()?
  let value = decode(file.read_text()?)
  if value == null { fail f"The archive state at {file} is unreadable or belongs to another account." }
  if value.account_id != account_id { fail f"The archive state at {file} is unreadable or belongs to another account." }
  value
}

## Publish a checkpoint atomically.
export proc write(file: Path, value: State) -> Result[Unit, Error] {
  let root = fs.open_root(file.parent())?
  let name: RelPath = fp"{file.name()}".require()?
  root.write_atomic(name, encode(value)?, mode: 0o600.clear_bits(fs.umask()?))
}
