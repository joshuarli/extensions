##! Fetch public player data and captions.

use captions
use chapters
use cli_args
use innertube
use metadata
use paragraphs
use render
use tracks

type Client = {clientName: Str, clientVersion: Str}
const WEB = Client(clientName: "WEB", clientVersion: "2.20240101.00.00")
const CLIENTS = [Client(clientName: "IOS", clientVersion: "20.10.3"), Client(clientName: "ANDROID", clientVersion: "20.10.38"), WEB]

## `Missing` means that YouTube plays the video and lists no captions. Other failures say nothing about captions.
export error TranscriptError = Missing

## The selected transcript and player metadata.
export type Video = {details: Map[Str], text: Str, srt: Str, languageCode: Str}

pure headers(language: Str?) -> Map[Str] {
  var values: Map[Str] = {}
  if language != null { values["Accept-Language"] = language? }
  values
}

proc post(endpoint: Str, context: Client, options: cli_args.Options) -> Result[Any, Error] {
  var fields = headers(options.language)
  if context.clientName == "ANDROID" { fields["User-Agent"] = "com.google.android.youtube/20.10.38 (Linux; U; Android 14)" }
  innertube.post(endpoint, {context: {client: context}, videoId: options.id}, fields, 4s)
}

type Player = {data: Map[Any]?, plays: Bool, refusal: Str?}

proc player(options: cli_args.Options) -> Result[Player, Error] {
  var plays = false
  var refusal: Str? = null
  for context in CLIENTS {
    let data = post("player", context, options) ?? { |_|
      eprint f"YouTube Transcript: player data fetch failed for {context.clientName} client"
      continue
    }
    if tracks.pick(data, options.language) != null { return Player(data: data.require(Map[Any])?, plays: true, refusal: null) }
    let status = innertube.text(data, ["playabilityStatus", "status"])
    if status == "OK" { plays = true } else if status != null and refusal == null {
      refusal = innertube.text(data, ["playabilityStatus", "reason"]) ?? status
    }
  }
  Player(data: null, plays:, refusal:)
}

## Only public HTTPS caption links on YouTube subdomains can be fetched.
export pure caption_url(value: Str) -> Bool {
  let url = net.parse_url(value) ?? { |_| return false }
  url.scheme == "https" and url.username == "" and url.password == "" and url.port == null and (url.host ?? "").ends_with(".youtube.com")
}

## Fetch a caption track as SRT text.
export proc subtitles(track: Str) -> Result[Str, Error] {
  guard caption_url(track) else { fail "Invalid caption URL." }
  let response = net.request({method: "GET", url: track + "&fmt=srt", headers: [{name: "User-Agent", value: "Mozilla/5.0"}], timeout: 15s, redirects: 0})?
  guard !response.truncated and response.status >= 200 and response.status < 300 else { fail "YouTube rejected the caption request." }
  let text = response.body.decode_lossy()
  fail "YouTube sent no captions." if " --> " not in text
  text
}

proc read_track(track: tracks.Track, language: Str?, markers: List[chapters.Chapter], details: Map[Str]) -> Result[Video?, Error] {
  let url = track.baseUrl ?? ""
  guard caption_url(url) else { fail "Invalid caption URL." }
  var fields = headers(language)
  fields["User-Agent"] = "Mozilla/5.0"
  let response = net.request({method: "GET", url, headers: [{name: key, value: fields[key]} for key in fields.keys()], timeout: 4s, redirects: 0})?
  guard !response.truncated and response.status >= 200 and response.status < 300 else { fail "YouTube rejected the caption request." }
  let segments = captions.parse(response.body.decode_lossy())?
  return null when segments.is_empty()
  let groups = paragraphs.by_transcript(segments)
  Video(details:, text: render.text(groups, markers), srt: render.subtitles(groups)?, languageCode: if track.languageCode == "" { "en" } else { track.languageCode })
}

pure missing(options: cli_args.Options, attempted: Str) -> Str {
  let detail = if options.language == null or options.id == "" { "" } else { f" Language preference: {options.language?}." }
  f"No transcript found for {options.url}. Attempted: {attempted}.{detail}"
}

## Retry player selection and retain the first usable transcript as fallback.
export proc fetch(options: cli_args.Options) -> Result[Video, Error] {
  if options.id == "" { fail missing(options, "video id") }
  let first = player(options)?
  let raw = first.data
  if raw == null {
    let message = missing(options, "InnerTube player data")
    return Err(TranscriptError.Missing(message)) when first.plays
    fail if first.refusal == null { message } else { f"{message} YouTube answered: {first.refusal}" }
  }
  let id = json.get(raw, ["videoDetails", "videoId"], json.get(raw, ["microformat", "playerMicroformatRenderer", "externalVideoId"], null))
  let inline = if id == options.id { tracks.pick(raw, options.language) } else { null }
  let next = post("next", WEB, options) ?? { |_|
    eprint "YouTube Transcript: chapter fetch failed"
    null
  }
  let details = metadata.details(raw, options.url, options.language)
  let markers = chapters.extract(next)
  let fresh = player(options)?.data
  let selected = tracks.pick(fresh, options.language)
  var result: Video? = null
  if inline != null and inline.baseUrl != null {
    result = read_track(inline?, options.language, markers, details) ?? { |_| eprint "YouTube Transcript: inline caption fetch failed"; null }
  }
  if selected != null and selected.baseUrl != null and selected.baseUrl != inline?.baseUrl {
    let updated = read_track(selected?, options.language, markers, details) ?? { |_| eprint "YouTube Transcript: API caption fetch failed"; null }
    if updated != null { result = updated }
  }
  if result == null or result.text == "" { fail missing(options, "caption tracks") }
  result?
}
