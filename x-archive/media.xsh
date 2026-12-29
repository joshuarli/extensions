##! Plan files from the saved post and its quoted media, without making requests.

use model

enum Kind: Str { Photo = "photo", Video = "video" }
## The index is the original position in the source media array.
export type Job = {tweet_id: Str, index: Int, kind: Kind, url: Str, filename: Str}
## Files in display order and the count of unusable references.
export type Plan = {jobs: List[Job], missing: Int}

pure extension(url: Str) -> Str {
  guard let parsed = net.parse_url(url) else { return "jpg" }
  let found = rx"\.(png|webp|gif|mp4)$".captures(parsed.path.lower())
  if found.len() == 2 { found[1] } else { "jpg" }
}

pure bitrate(variant: Any) -> Float {
  let value = json.get(variant, ["bitrate"], null)
  if let Ok(n) = value.require(Int) { return n.float() }
  value.require(Float) ?? 0.0
}

pure video(item: Any) -> Str? {
  var best: Str? = null
  var highest = 0.0
  for variant in model.items(item, ["variants"]) {
    continue when model.text(variant, ["content_type"]) != "video/mp4"
    let url = model.text(variant, ["url"]) ?? ""
    continue when url == ""
    let rate = bitrate(variant)
    if best == null or rate > highest { best = url; highest = rate }
  }
  best
}

pure files(source: model.Post, id: Str, infix: Str) -> Plan {
  var result = Plan(jobs: [], missing: 0)
  if "media" not in source or model.text(source, ["status"]) == "unavailable" { return result }
  guard let entries = source["media"].require(List[Any]) else { return Plan(jobs: [], missing: 1) }
  for index, item in entries {
    let kind = model.text(item, ["type"]) ?? ""
    let url = match kind {
      "photo" => model.text(item, ["url"])
      "video" | "animated_gif" => video(item)
      else => null
    }
    if url == null or url == "" { result.missing += 1; continue }
    let ext = if kind == "photo" { extension(url) } else { "mp4" }
    let filename = f"{id}{infix}_{index}.{ext}"
    result.jobs += [Job(tweet_id: id, index:, kind: if kind == "photo" { Photo } else { Video }, url:, filename:)]
  }
  result
}

## Preserve holes in the media arrays and keep quoted file names distinct.
export pure plan(post: model.Post) -> Plan {
  if model.text(post, ["status"]) != "available" { return Plan(jobs: [], missing: 0) }
  let raw = model.text(post, ["tweet_id"]) ?? ""
  if raw == "" { return Plan(jobs: [], missing: 1) }
  let clean = rx"[^A-Za-z0-9_-]".replace(raw, with: "")
  let id = if clean == "" { "unknown" } else { clean }
  let own = files(post, id, "")
  let quoted = files(json.get(post, ["quoted_tweet"], null).require(Map[Any]) ?? {}, id, "_quoted")
  Plan(jobs: own.jobs + quoted.jobs, missing: own.missing + quoted.missing)
}
