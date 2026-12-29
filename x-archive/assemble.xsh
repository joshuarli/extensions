##! Assemble saved bookmark observations for export.

use bookmark
use collation
use model
use store

enum Coverage: Str { Complete = "complete", Partial = "partial", NotChecked = "not_checked" }
enum ArchiveKind: Str { Cumulative = "cumulative" }
enum Tool: Str { Bookmarks = "x-bookmarks", Likes = "x-likes" }
type Scan = {started_at: Str, updated_at: Str, bookmarks: Coverage, folders: Coverage, reason: Str}
type SortedPost = {index: Str, body: Map[Any]}
type Collection = {bookmarks: Coverage, folders: Coverage, reason: Str}
type Stats = {total_bookmarks: Int, available_bookmarks: Int, unavailable_bookmarks: Int, total_folders: Int}
type Metadata = {tool: Tool, schema_version: Int, kind: ArchiveKind, exported_at: Str, user_id: Str, collection: Collection, stats: Stats}
## A bookmark archive ready for serialization.
export type Archive = {export_metadata: Metadata, folders: List[store.Folder], bookmarks: List[Map[Any]]}

type Ordered = {posts: List[model.Post], available: Int}

proc ordered(snapshot: store.Snapshot, folders: Bool, defer_unsupported: Bool) -> Result[Ordered, Error] {
  var posts: List[SortedPost] = []
  var available = 0
  var defer_sort = false
  var names: Map[Str] = {}
  for folder in snapshot.folders { names[folder.id] = folder.name }
  for saved in snapshot.posts {
    let item = bookmark.restore(saved)?
    var fields = bookmark.view(item)?
    let key = fields["sort_index"].require(Str?)?
    if defer_unsupported and (key == null or rx"[^ -~]".matches(key)) { defer_sort = true }
    let index = if defer_sort { "" } else { collation.key(key ?? "")? }
    if folders {
      let ids = fields["folder_ids"].require(List[Str])?
      fields["folders"] = [names.get(id) ?? id for id in ids]
    }
    posts += [SortedPost(index:, body: fields)]
    if fields["status"] == "available" { available += 1 }
  }
  let sorted = if defer_sort { posts } else { posts |> sort-by(desc: true) .index }
  Ordered(posts: [row.body for row in sorted], available:)
}

pure scan_fields(text: Str) -> Map[Any] {
  let fields = (json.decode(text) ?? null).require(Map[Any]) ?? {}
  if "cursors" in fields and fields["cursors"].require(Map[Str]) is Err(_) { return {} }
  fields
}

## Join saved folder names against the latest view of each bookmark.
export proc bookmarks(snapshot: store.Snapshot, user_id: Str, exported_at: Str, defer_unsupported = false) -> Result[Archive, Error] {
  let view = ordered(snapshot, true, defer_unsupported)?
  let posts = view.posts
  let available = view.available
  var coverage: Coverage = .NotChecked
  var folders_coverage: Coverage = .NotChecked
  var reason = "not_scanned"
  if snapshot.state_json != null {
    let state = scan_fields(snapshot.state_json).require(Scan)
    if let Ok(found) = state {
      coverage = found.bookmarks
      folders_coverage = found.folders
      reason = found.reason
    }
  }
  let folders = snapshot.folders
  let collection = Collection(bookmarks: coverage, folders: folders_coverage, reason:)
  let stats = Stats(total_bookmarks: posts.len(), available_bookmarks: available, unavailable_bookmarks: posts.len() - available, total_folders: folders.len())
  let metadata = Metadata(tool: .Bookmarks, schema_version: 3, kind: .Cumulative, exported_at:, user_id:, collection:, stats:)
  Archive(export_metadata: metadata, folders:, bookmarks: posts)
}

type LikeScan = {started_at: Str, updated_at: Str, likes: Coverage, reason: Str}
type LikeCollection = {likes: Coverage, reason: Str}
type LikeStats = {total_likes: Int, available_likes: Int, unavailable_likes: Int, media_items: Int, media_missing: Int}
type LikeMetadata = {tool: Tool, schema_version: Int, kind: ArchiveKind, exported_at: Str, user_id: Str, collection: LikeCollection, stats: LikeStats}
## Cumulative schema v3 like export.
export type LikesArchive = {export_metadata: LikeMetadata, likes: List[model.Post]}

pure usable(item: Any) -> Bool {
  let kind = model.text(item, ["type"]) ?? ""
  if kind == "photo" { return (model.text(item, ["url"]) ?? "") != "" }
  if kind not in ["video", "animated_gif"] { return false }
  for variant in model.items(item, ["variants"]) {
    if model.text(variant, ["content_type"]) == "video/mp4" and (model.text(variant, ["url"]) ?? "") != "" { return true }
  }
  false
}

## Count present media references and missing variants without contacting the network.
export proc likes(snapshot: store.Snapshot, user_id: Str, exported_at: Str, defer_unsupported = false) -> Result[LikesArchive, Error] {
  let view = ordered(snapshot, false, defer_unsupported)?
  var collection = LikeCollection(likes: .NotChecked, reason: "not_scanned")
  if snapshot.state_json != null {
    if let Ok(scan) = scan_fields(snapshot.state_json).require(LikeScan) {
      collection = LikeCollection(likes: scan.likes, reason: scan.reason)
    }
  }
  var items = 0
  var missing = 0
  for post in view.posts {
    continue when post["status"] != "available"
    if post["tweet_id"] == "" { missing += 1; continue }
    let quoted = json.get(post, ["quoted_tweet"], null).require(Map[Any]) ?? {}
    for source in [post, quoted] {
      continue when "media" not in source or model.text(source, ["status"]) == "unavailable"
      let entries = source["media"].require(List[Any])
      if entries is Err(_) { missing += 1; continue }
      for item in entries? {
        if usable(item) { items += 1 } else { missing += 1 }
      }
    }
  }
  let stats = LikeStats(total_likes: view.posts.len(), available_likes: view.available, unavailable_likes: view.posts.len() - view.available, media_items: items, media_missing: missing)
  let metadata = LikeMetadata(tool: .Likes, schema_version: 3, kind: .Cumulative, exported_at:, user_id:, collection:, stats:)
  LikesArchive(export_metadata: metadata, likes: view.posts)
}
