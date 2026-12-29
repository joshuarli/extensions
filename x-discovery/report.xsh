##! Render a saved discovery report.

## A saved example displayed in the report.
export type Example = {source_url: Str, score: Any, text: Str}

enum Role { Author, Curator, Both }
enum Uncertainty { Thin, Moderate, Low }
enum Source { Feed, Profile }
type WireAccount = {handle: Str, author_id: Str, role: Str, relevant_posts: Int, posts_examined: Int, resource_links: Int, uncertainty: Str, reason: Str, examples: List[Example], link_examples: List[Str]}
type Account = {wire: WireAccount, role: Role, uncertainty: Uncertainty}

pure role(value: Str) -> Role? {
  match value { "author" => .Author, "curator" => .Curator, "both" => .Both, else => null }
}

pure uncertainty(value: Str) -> Uncertainty? {
  match value { "thin" => .Thin, "moderate" => .Moderate, "low" => .Low, else => null }
}

pure source(value: Str) -> Source? {
  match value { "feed" => .Feed, "profile" => .Profile, else => null }
}

proc validate_number(value: Any) -> Result[Unit, Error] {
  if value.require(Int) is Ok(_) { return }
  let _ = value.require(Float)?
}

proc validate_account(value: Any) -> Result[Account, Error] {
  let wire = value.require(WireAccount)?
  let role = role(wire.role)
  let uncertainty = uncertainty(wire.uncertainty)
  fail "invalid account role" if role == null
  fail "invalid uncertainty" if uncertainty == null
  for key in ["relevant_ratio", "consistency", "score"] { validate_number(json.get(value, [key])?) }
  for key in ["first_seen", "last_seen", "version"] { let _ = json.get(value, [key])?.require(Str)? }
  for name in json.get(value, ["sample_sources"])?.require(List[Str])? {
    fail "invalid sample source" if source(name) == null
  }
  for example in json.get(value, ["examples"])?.require(List[Any])? {
    validate_number(json.get(example, ["score"])?)
    let _ = json.get(example, ["reason"])?.require(Str)?
  }
  Account(wire:, role:, uncertainty:)
}

## Require the complete persisted account shape before reusing cached findings.
export proc validate(items: List[Any]) {
  for item in items { let _ = validate_account(item)? }
}

proc read_accounts(file: Path) -> Result[List[Account], Error] {
  var accounts: List[Account] = []
  for value in json.read(file)?.require(List[Any])? { accounts += [validate_account(value)?] }
  accounts
}

## Render existing findings and runs from a discovery directory.
export proc render(out: Path) -> Result[Str, Error] {
  let db = sqlite.open(out / "discovery.db", mode: .ReadOnly)?
  defer { db.close() }
  let rows = db.query("SELECT stop_reason FROM runs ORDER BY started_at DESC")?.rows
  let reason = if rows.is_empty() { "none" } else { rows[0][0].require(Str) ?? "none" }
  let accounts = read_accounts(out / "accounts.json") ?? []
  var lines = ["# Arthouse discovery", "", f"Runs: {rows.len()}. Latest stop reason: {reason}.", ""]
  for account in accounts |> take(20) {
    let wire = account.wire
    let role = match account.role { Author => "author", Curator => "curator", Both => "both" }
    let uncertainty = match account.uncertainty { Thin => "thin", Moderate => "moderate", Low => "low" }
    lines += [f"## @{wire.handle} ({wire.author_id})"]
    lines += [f"Role: {role}. Relevant posts: {wire.relevant_posts}/{wire.posts_examined}. Resource links: {wire.resource_links}. Uncertainty: {uncertainty}."]
    lines += [wire.reason]
    for example in wire.examples { lines += [f"- {example.source_url} — score {json.encode(example.score)?}: {example.text}"] }
    for link in wire.link_examples { lines += [f"- link: {link}"] }
    lines += [""]
  }
  lines.join("\n")
}
