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
  value.require(Bookmark)?
}
