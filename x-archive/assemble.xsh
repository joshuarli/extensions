##! Assemble saved bookmark observations for export.

use bookmark
use store

enum Coverage: Str { Complete = "complete", Partial = "partial", NotChecked = "not_checked" }
enum ArchiveKind: Str { Cumulative = "cumulative" }
enum Tool: Str { Bookmarks = "x-bookmarks" }
type Scan = {started_at: Str, updated_at: Str, bookmarks: Coverage, folders: Coverage, reason: Str}
type SortedPost = {index: Str, body: Map[Any]}
type Collection = {bookmarks: Coverage, folders: Coverage, reason: Str}
type Stats = {total_bookmarks: Int, available_bookmarks: Int, unavailable_bookmarks: Int, total_folders: Int}
type Metadata = {tool: Tool, schema_version: Int, kind: ArchiveKind, exported_at: Str, user_id: Str, collection: Collection, stats: Stats}
## A bookmark archive ready for serialization.
export type Archive = {export_metadata: Metadata, folders: List[store.Folder], bookmarks: List[Map[Any]]}

## Assemble a bookmark export from saved records with no raw payload or media.
export proc bookmarks(snapshot: store.Snapshot, user_id: Str, exported_at: Str) -> Result[Archive, Error] {
  var posts: List[SortedPost] = []
  var available = 0
  for saved in snapshot.posts {
    if saved.raw_tweet != null { fail "Raw tweet re-derivation is not implemented" }
    let decoded = bookmark.decode(saved)?
    let index = decoded.sort_index ?? ""
    if !rx"^[0-9]*$".matches(index) { fail "Non-numeric sort index is not implemented" }
    var fields = json.decode(saved.json)?.require(Map[Any])?
    if "media" in fields and fields["media"] != null and fields["media"] != [] { fail "Media export is not implemented" }
    if "quoted_tweet" in fields and fields["quoted_tweet"] != null { fail "Quoted tweet export is not implemented" }
    let known = ["tweet_id", "sort_index", "status", "unavailable_reason", "created_at", "full_text", "lang", "source", "conversation_id", "in_reply_to_tweet_id", "in_reply_to_user_id", "author", "metrics", "entities", "media", "quoted_tweet", "card", "reposted_by", "repost_of", "folder_ids", "observed_at", "first_seen_at"]
    for key in fields.keys() { if key not in known { fields = fields.remove(key) } }
    var names: List[Str] = []
    for id in decoded.folder_ids {
      var name = id
      for folder in snapshot.folders { if folder.id == id { name = folder.name } }
      names += [name]
    }
    fields["folders"] = names
    posts += [SortedPost(index:, body: fields)]
    if decoded.status == bookmark.Available { available += 1 }
  }
  var coverage: Coverage = .NotChecked
  var folders_coverage: Coverage = .NotChecked
  var reason = "not_scanned"
  if snapshot.state_json != null {
    let state = json.decode(snapshot.state_json)?.require(Scan)
    if let Ok(found) = state {
      coverage = found.bookmarks
      folders_coverage = found.folders
      reason = found.reason
    }
  }
  let bodies = [row.body for row in posts |> sort-by(desc: true) .index]
  let folders = snapshot.folders
  let collection = Collection(bookmarks: coverage, folders: folders_coverage, reason:)
  let stats = Stats(total_bookmarks: posts.len(), available_bookmarks: available, unavailable_bookmarks: posts.len() - available, total_folders: folders.len())
  let metadata = Metadata(tool: .Bookmarks, schema_version: 3, kind: .Cumulative, exported_at:, user_id:, collection:, stats:)
  Archive(export_metadata: metadata, folders:, bookmarks: bodies)
}
