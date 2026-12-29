##! Decode archive record envelopes for resume.

## The fields used to decide whether a conversation needs another fetch.
export type Saved = {id: Str, title: Str, created_ms: Float, updated_ms: Float, url: Str, digest: Str, record: Any}
## Retain only metadata after decoding each record body.
export type Version = {title: Str, updated_ms: Float, digest: Str}

## Project a saved envelope into the resume index.
export pure version_of(item: Saved) -> Version {
  Version(title: item.title, updated_ms: item.updated_ms, digest: item.digest)
}

## Latest records and the number of invalid lines.
export type Scan = {by_id: Map[Version], undecodable: Int}

pure numeric(value: Any) -> Float? {
  if let Ok(n) = value.require(Int) { return n.float() }
  if let Ok(n) = value.require(Float) { return n }
  null
}

## Validate an archive record line, or return null.
export pure decode(line: Str) -> Saved? {
  let raw = json.decode(line) ?? null
  guard let envelope = raw.require(Map[Any]) else { return null }
  if json.get(envelope, ["format"], null) != "chatgpt-archive-record" { return null }
  let version = json.get(envelope, ["version"], null)
  if version != 1 and version != 1.0 { return null }
  guard let id = json.get(envelope, ["id"], null).require(Str) else { return null }
  guard let title = json.get(envelope, ["title"], null).require(Str) else { return null }
  guard let created_ms = numeric(json.get(envelope, ["createdMs"], null)) else { return null }
  guard let updated_ms = numeric(json.get(envelope, ["updatedMs"], null)) else { return null }
  guard let url = json.get(envelope, ["url"], null).require(Str) else { return null }
  guard let digest = json.get(envelope, ["recordSha256"], null).require(Str) else { return null }
  if "record" not in envelope { return null }
  Saved(id:, title:, created_ms:, updated_ms:, url:, digest:, record: envelope["record"])
}

## Keep the last valid version of each id and count invalid lines.
export pure scan(content: Str) -> Scan {
  var by_id: Map[Version] = {}
  var undecodable = 0
  for line in content.split("\n") {
    continue if line == ""
    let saved = decode(line)
    if saved == null { undecodable += 1 } else { by_id[saved.id] = version_of(saved) }
  }
  Scan(by_id:, undecodable:)
}

## A listing entry needs a new version if it is missing, newer, or renamed.
export pure needs_fetch(saved: Version?, title: Str, updated_ms: Float) -> Bool {
  if saved == null { true } else { saved.updated_ms < updated_ms or saved.title != title }
}
