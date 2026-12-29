##! Decode stored bookmark records.

use model
use store

## The status stored with an observed post.
export enum Availability: Str { Available = "available", Unavailable = "unavailable" }
## Required bookmark fields decoded from a persisted record.
export type Bookmark = {tweet_id: Str, sort_index: Str?, status: Availability, folder_ids: List[Str], observed_at: Str}

## Decode the required fields while retaining the source JSON for export.
export proc decode(post: store.Post) -> Result[Bookmark, Error] {
  let value = json.decode(post.json)?
  let fields = value.require(Map[Any])?
  if "sort_index" not in fields { fail "Bookmark is missing sort_index" }
  for key in ["unavailable_reason", "full_text", "repost_of", "first_seen_at"] {
    if key in fields { let _ = fields[key].require(Str)? }
  }
  for key in ["created_at", "lang", "source", "conversation_id", "in_reply_to_tweet_id", "in_reply_to_user_id"] {
    if key in fields { let _ = fields[key].require(Str?)? }
  }
  value.require(Bookmark)?
}

## Validate the persisted shape and keep raw payloads separate from normalized fields.
export proc restore(post: store.Post) -> Result[model.Saved, Error] {
  let decoded = decode(post)?
  var fields = json.decode(post.json)?.require(Map[Any])?
  let raw = if post.raw_tweet != null { post.raw_tweet } else if "raw_tweet" in fields { json.encode(fields["raw_tweet"])? } else { null }
  let known = ["tweet_id", "sort_index", "status", "unavailable_reason", "created_at", "full_text", "lang", "source", "conversation_id", "in_reply_to_tweet_id", "in_reply_to_user_id", "author", "metrics", "entities", "media", "quoted_tweet", "card", "reposted_by", "repost_of", "folder_ids", "observed_at", "first_seen_at"]
  for key in fields.keys() { if key not in known { fields = fields.remove(key) } }
  model.Saved(id: decoded.tweet_id, post: fields, raw:)
}

## Recompute available content without replacing observed status or folder membership.
export proc view(item: model.Saved) -> Result[model.Post, Error] {
  if item.raw == null { return item.post }
  let raw = json.decode(item.raw)?
  var fields = model.rederive(item.post, raw, retain_first_seen: false)
  fields["raw_tweet"] = raw
  fields
}

## Retain known content after a tombstone and combine folder membership in encounter order.
export proc merge(previous: store.Post?, incoming: store.Post, folder: Str?) -> Result[store.Post, Error] {
  let prior = if previous == null { null } else { restore(previous)? }
  let next = restore(incoming)?
  if prior != null and prior.id != next.id { fail "Cannot merge different posts" }
  let merged = model.merge(prior, next)
  var fields = merged.post
  var ids = fields["folder_ids"].require(List[Str])?
  if folder != null and folder != "" { ids += [folder] }
  fields["folder_ids"] = ids |> unique-by .
  if fields["status"] == "available" { fields = fields.remove("unavailable_reason") }
  if json.get(fields, ["first_seen_at"], null) == null { fields = fields.remove("first_seen_at") }
  store.Post(json: json.encode(fields)?, raw_tweet: merged.raw)
}
