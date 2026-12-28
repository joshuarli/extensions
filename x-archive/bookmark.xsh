##! Decode stored bookmark records.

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
