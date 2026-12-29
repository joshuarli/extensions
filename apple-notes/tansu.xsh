##! Tansu import requests for Apple Notes.

## A validated server origin and client token.
export type Connection = {origin: Str, token: Str}
## An unusable server or token file, a rejected note, or a fatal service failure.
export error Failure = Usage | Refused | Service
## One note for the Tansu ingestion API.
export type Item = {source: Str, externalId: Str, title: Str, url: Str?, capturedAtMs: Int, markdown: Str}
enum Scope: Str { Save = "save", Import = "import", Read = "read" }
type Info = {name: Str, vaultName: Str, scopes: List[Scope]}
type Known = {externalIds: List[Str]}
type Image = {markdown: Str}
enum Outcome: Str { Created = "created", Updated = "updated", Unchanged = "unchanged", Kept = "keptEdited", Deleted = "deleted", Rejected = "rejected" }
type ResultItem = {kind: Outcome, noteId: Str?, path: Str?, message: Str?}
type Reply = {results: List[ResultItem]}
const INVALID = "Tansu sent a response this extension does not understand."

## Accept HTTPS origins and the two local development hosts supported by the browser client.
export pure connection(server: Str, token: Str) -> Result[Connection, Error] {
  let url = net.parse_url(server.trim()) ?? { |_| return Err(Failure.Usage("Enter the server's full address, such as https://notes.example.com.")) }
  if url.path != "/" or (url.query ?? "") != "" or (url.fragment ?? "") != "" or url.username != "" or url.password != "" {
    return Err(Failure.Usage("Enter only the server's address, without a path or a login."))
  }
  if url.origin == null or (url.scheme != "https" and !(url.scheme == "http" and (url.host ?? "") in ["127.0.0.1", "localhost"])) {
    return Err(Failure.Usage("The server must use HTTPS unless it runs on this computer."))
  }
  guard rx"^tansu_[a-zA-Z0-9_-]+$".matches(token.trim()) else { return Err(Failure.Usage("Paste the whole token that tansu client add printed.")) }
  Connection(origin: url.origin?, token: token.trim())
}

proc request(client: Connection, path: Str, body: Bytes?, mime = "application/json") -> Result[Any, Error] {
  let url = client.origin + "/api/v2/client" + path
  let headers = [{name: "Authorization", value: "Bearer " + client.token}]
  let result = if body == null {
    net.request({url, method: "GET", headers, redirects: 0, timeout: 30s, fail_status: false})
  } else {
    net.request({url, method: "POST", headers: [@headers, {name: "Content-Type", value: mime}], body: body?, redirects: 0, timeout: 30s, fail_status: false})
  }
  let response = result ?? { |_| return Err(Failure.Service("Tansu cannot be reached.")) }
  let status = response.status
  if status == 401 { return Err(Failure.Service("Tansu rejected the token. Create a new one with tansu client add.")) }
  if status == 403 { return Err(Failure.Service("The token lacks a scope this action needs. Create one with save,import.")) }
  if status in [400, 413, 422] { return Err(Failure.Refused(f"Tansu answered with HTTP {status}.")) }
  if status < 200 or status >= 300 { return Err(Failure.Service(f"Tansu answered with HTTP {status}.")) }
  return Err(Failure.Service(INVALID)) when response.truncated
  let value = json.decode(response.body.decode_lossy()) ?? { |_| return Err(Failure.Service(INVALID)) }
  Ok(value)
}

## Validate the connection before reading any Notes data.
export proc check(client: Connection) -> Result[Unit, Error] {
  let _ = request(client, "", null)?.require(Info) ?? { |_| return Err(Failure.Service(INVALID)) }
  Ok(())
}

## Look up a batch of up to 100 note identifiers.
export proc known(client: Connection, ids: List[Str]) -> Result[List[Str], Error] {
  let body = bytes.from_text(json.encode({source: "apple-notes", externalIds: ids})?)
  let result = request(client, "/items/known", body)?.require(Known) ?? { |_| return Err(Failure.Service(INVALID)) }
  result.externalIds
}

## Return the vault's Markdown embed for a converted picture.
export proc upload(client: Connection, webp: Bytes) -> Result[Str, Error] {
  let result = request(client, "/images", webp, "image/webp")?.require(Image) ?? { |_| return Err(Failure.Service(INVALID)) }
  result.markdown
}

## Save one note and distinguish a per-note rejection from a transport failure.
export proc save(client: Connection, item: Item) -> Result[Unit, Error] {
  let body = bytes.from_text(json.encode({items: [item]})?)
  let reply = request(client, "/items", body)?.require(Reply) ?? { |_| return Err(Failure.Service(INVALID)) }
  guard reply.results.len() == 1 else { return Err(Failure.Service(INVALID)) }
  let outcome = reply.results[0]
  if outcome.kind == .Rejected and outcome.message != null { return Err(Failure.Refused(outcome.message?)) }
  if outcome.kind == .Rejected or outcome.noteId == null or (outcome.kind != .Deleted and outcome.path == null) { return Err(Failure.Service(INVALID)) }
  Ok(())
}
