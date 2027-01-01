##! List the videos of a YouTube playlist.

use innertube

const WEB: Map[Str] = {clientName: "WEB", clientVersion: "2.20260708.00.00", hl: "en"}
const PAGES = 200
## A playlist's title and video ids in order.
export type Playlist = {title: Str, ids: List[Str]}

## The video ids on one page of playlist data.
export pure videos(data: Any) -> List[Str] {
  let rows = [innertube.text(row, ["contentId"]) for row in innertube.find_all(data, "lockupViewModel") if innertube.text(row, ["contentType"]) == "LOCKUP_CONTENT_TYPE_VIDEO"]
  let older = [innertube.text(row, ["videoId"]) for row in innertube.find_all(data, "playlistVideoRenderer")]
  [id ?? "" for id in rows + older if rx"^[A-Za-z0-9_-]{11}$".matches(id ?? "")]
}

## The token for the next page, when there is one.
export pure continuation(data: Any) -> Str? {
  for name in ["continuationItemViewModel", "continuationItemRenderer"] {
    for row in innertube.find_all(data, name) {
      for command in innertube.find_all(row, "continuationCommand") {
        if let token = innertube.text(command, ["token"]) { return token }
        if let token = innertube.text(command, ["innertubeCommand", "continuationCommand", "token"]) { return token }
      }
    }
  }
  null
}

## Read every page of a playlist.
export proc read(id: Str) -> Result[Playlist, Error] {
  let first = innertube.post("browse", {context: {client: WEB}, browseId: "VL" + id}, {}, 15s)?
  let title = innertube.text(first, ["metadata", "playlistMetadataRenderer", "title"])
  fail "YouTube does not offer this playlist. It may be private, or a mix made for one viewer." if title == null
  var ids = videos(first)
  var token = continuation(first)
  for _ in range(PAGES) {
    break when token == null
    let page = innertube.post("browse", {context: {client: WEB}, continuation: token}, {}, 15s)?
    let more = videos(page)
    ids += more
    token = if more.is_empty() { null } else { continuation(page) }
  }
  fail f"The playlist has more than {PAGES} pages." if token != null
  fail "The playlist has no videos." if ids.is_empty()
  Playlist(title: title ?? "", ids:)
}
