##! Read a video's streams and metadata from YouTube's players.

use chapters
use formats
use innertube
use metadata
use solver

const WEB: Map[Str] = {clientName: "WEB", clientVersion: "2.20260708.00.00", hl: "en"}
# This player serves plain stream addresses, except for videos made for kids.
const HEADSET: Map[Str] = {clientName: "VISIONOS", clientVersion: "1.02", deviceMake: "Apple", deviceModel: "RealityDevice17,1", osName: "visionOS", osVersion: "26.5.23O471", hl: "en", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15"}
const TV: Map[Str] = {clientName: "TVHTML5", clientVersion: "5.20260707", deviceMake: "Samsung", deviceModel: "UKS9800", osName: "Tizen", osVersion: "2.4.0", hl: "en", userAgent: "Mozilla/5.0 (SMART-TV; Linux; Tizen 2.4.0) AppleWebKit/538.1 (KHTML, like Gecko) Version/2.4.0 TV Safari/538.1"}

## A playable video and the streams chosen from it.
export type Video = {id: Str, details: Map[Str], seconds: Int, chapters: List[chapters.Chapter], thumbnail: Str?, wait: Int, player: Any, video: formats.Format?, audio: formats.Format}

proc ask(client: Map[Str], id: Str, visitor: Str, extra: Map[Any]) -> Result[Any, Error] {
  var context = client
  context["visitorData"] = visitor
  var body: Map[Any] = {context: {client: context}, videoId: id}
  for {key, value} in extra { body[key] = value }
  let fields: Map[Str] = {"User-Agent": client["userAgent"], "X-Goog-Visitor-Id": visitor}
  innertube.post("player", body, fields, 15s)
}

pure status(player: Any) -> Str { innertube.text(player, ["playabilityStatus", "status"]) ?? "" }

pure refusal(player: Any) -> Str {
  let reason = innertube.text(player, ["playabilityStatus", "reason"]) ?? "no reason given"
  f"YouTube does not offer this video: {reason}"
}

proc page(url: Str, agent: Str) -> Result[Str, Error] {
  net.request({method: "GET", url, headers: [{name: "User-Agent", value: agent}], timeout: 30s, redirects: 3, fail_status: true})?.body.decode_lossy()
}

pure captured(pattern: Regex, text: Str, what: Str) -> Result[Str, Error] {
  let parts = pattern.captures(text)
  fail f"YouTube's TV player page has no {what}." if parts.is_empty()
  parts[1]
}

## Seconds until YouTube honors the addresses: the skip time or length of each advertisement before the video.
export pure advertisement(player: Any) -> Int {
  var starts: List[Any] = []
  for row in innertube.find_all(json.get(player, ["adPlacements"], []), "adPlacementRenderer") {
    if innertube.text(row, ["config", "adPlacementConfig", "kind"]) == "AD_PLACEMENT_KIND_START" { starts += [row] }
  }
  for row in innertube.find_all(json.get(player, ["adSlots"], []), "adSlotRenderer") {
    if innertube.text(row, ["adSlotMetadata", "triggerEvent"]) == "SLOT_TRIGGER_EVENT_BEFORE_CONTENT" { starts += [row] }
  }
  var milliseconds = 0
  for advert in innertube.find_all(starts, "instreamVideoAdRenderer") {
    let skip = json.get(advert, ["skipOffsetMilliseconds"], null).require(Int) ?? -1
    let length = rx"(?:^|&)length_seconds=([0-9]+)".captures(innertube.text(advert, ["playerVars"]) ?? "")
    milliseconds += if skip >= 0 { skip } else if length.is_empty() { 0 } else { (length[1].parse_int() ?? 0) * 1000 }
  }
  (milliseconds + 999) / 1000
}

type Picture = {url: Str}
type Choice = {player: Any, video: formats.Format?, audio: formats.Format}

pure choose(player: Any, height: Int?) -> Result[Choice, Error] {
  if json.get(player, ["videoDetails", "isLive"], false) == true { fail "Live streams cannot be downloaded until they end." }
  let rows = formats.decode(player)?
  let audio = formats.audio(rows)
  fail "YouTube offers no audio stream for this video." if audio == null
  let video = if height == null { null } else { formats.video(rows, height) }
  fail f"YouTube offers no video stream of {height ?? 0}p or less." if height != null and video == null
  Choice(player:, video:, audio:)
}

proc through_tv(id: Str, visitor: Str, height: Int?) -> Result[Choice, Error] {
  let agent = TV["userAgent"]
  let script = captured(rx"""\x22(?:PLAYER_JS_URL|jsUrl)\x22:\x22(/s/player/[^\x22]+)\x22""", page("https://www.youtube.com/tv", agent)?, "script address")?
  let code = page("https://www.youtube.com" + script, agent)?
  let stamp = captured(rx"(?:signatureTimestamp|sts)\s*:\s*([0-9]{5})", code, "signature timestamp")?
  let player = ask(TV, id, visitor, {playbackContext: {contentPlaybackContext: {html5Preference: "HTML5_PREF_WANTS", signatureTimestamp: stamp.parse_int()?}}})?
  fail refusal(player) if status(player) != "OK"
  var choice = choose(player, height)?
  let video = choice.video
  let unlocked = solver.unlock(if video == null { [choice.audio] } else { [choice.audio, video] }, code)?
  choice.audio = unlocked[0]
  if video != null { choice.video = unlocked[1] }
  choice
}

## Fetch a video and choose its streams; no height selects audio alone.
export proc open(id: Str, height: Int?) -> Result[Video, Error] {
  let web = innertube.post("player", {context: {client: WEB}, videoId: id}, {}, 15s)?
  let visitor = innertube.text(web, ["responseContext", "visitorData"])
  fail "YouTube did not start a visitor session." if visitor == null
  let player = ask(HEADSET, id, visitor, {})?
  let choice = if status(player) == "UNPLAYABLE" {
    eprint f"{id}: trying YouTube's TV player, which needs Node"
    through_tv(id, visitor, height)?
  } else {
    fail refusal(player) if status(player) != "OK"
    choose(player, height)?
  }
  let chosen = choice.player
  fail "YouTube answered with a different video." if innertube.text(chosen, ["videoDetails", "videoId"]) != id
  var details = metadata.details(chosen, f"https://www.youtube.com/watch?v={id}", null)
  # The TV player leaves out the title, author and description.
  let page = json.get(web, ["microformat", "playerMicroformatRenderer"], {})
  let known: Map[Str?] = {title: innertube.text(page, ["title", "simpleText"]), author: innertube.text(page, ["ownerChannelName"]), description: innertube.text(page, ["description", "simpleText"]), published: innertube.text(page, ["publishDate"])}
  for {key, value} in known {
    if value != null and key not in details { details[key] = value }
  }
  let next = innertube.post("next", {context: {client: WEB}, videoId: id}, {}, 15s) ?? { |_|
    eprint f"{id}: chapters are unavailable"
    null
  }
  let pictures = json.get(chosen, ["videoDetails", "thumbnail", "thumbnails"], []).require(List[Picture]) ?? []
  let thumbnail = if pictures.is_empty() { null } else { pictures[-1].url }
  Video(id:, details:, seconds: (innertube.text(chosen, ["videoDetails", "lengthSeconds"]) ?? "0").parse_int() ?? 0, chapters: chapters.extract(next), thumbnail:, wait: advertisement(chosen), player: chosen, video: choice.video, audio: choice.audio)
}
