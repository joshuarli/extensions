##! Select a caption track from YouTube player data.

## A caption track exposed by the player.
export type Track = {languageCode: Str, kind: Str?, baseUrl: Str?}
type Audio = {audioTrackId: Str?, captionTrackIndices: List[Any]?, defaultCaptionTrackIndex: Any?}
type Renderer = {captionTracks: List[Track]?, audioTracks: List[Audio]?, defaultAudioTrackIndex: Any?, defaultCaptionTrackIndex: Any?}
type Captions = {playerCaptionsTracklistRenderer: Renderer?}
type Details = {videoId: Str?}
type MicroRenderer = {externalVideoId: Str?}
type Micro = {playerMicroformatRenderer: MicroRenderer?}
type Player = {videoDetails: Details?, microformat: Micro?, captions: Captions?}
enum LanguageMatch { Exact, Base, Regional }

pure norm(code: Str) -> Str { code.trim().replace("_", with: "-").lower() }
pure base(code: Str) -> Str { norm(code).split("-")[0] }

pure valid(value: Any?, length: Int) -> Int? {
  if let Ok(index) = value.require(Int) {
    return index when index >= 0 and index < length
  }
  null
}

pure preferred(tracks: List[Track], language: Str) -> Track? {
  let wanted = norm(language)
  let root = base(language)
  let modes: List[LanguageMatch] = [Exact, Base, Regional]
  for mode in modes {
    let candidates = [track for track in tracks if match mode {
      Exact => norm(track.languageCode) == wanted
      Base => norm(track.languageCode) == root
      Regional => base(track.languageCode) == root
    }]
    if !candidates.is_empty() {
      for track in candidates { return track when track.kind != "asr" }
      return candidates[0]
    }
  }
  null
}

## Decode player captions and select the requested or default track.
export pure pick(raw: Any, language: Str?) -> Track? {
  let player = raw.require(Player) ?? null
  return null when player == null
  let renderer = player.captions?.playerCaptionsTracklistRenderer
  return null when renderer == null
  let tracks = renderer.captionTracks ?? []
  return null when tracks.is_empty()
  if language != null and language != "" {
    if let found = preferred(tracks, language) { return found }
  }
  let audio = renderer.audioTracks ?? []
  let default_index = valid(renderer.defaultAudioTrackIndex, audio.len())
  let default_audio = if default_index != null { audio[default_index] } else if audio.len() == 1 { audio[0] } else { null }
  let explicit = if default_audio != null { default_audio } else if !audio.is_empty() { audio[0] } else { null }
  var caption_index = valid(explicit?.defaultCaptionTrackIndex, tracks.len())
  if caption_index == null { caption_index = valid(renderer.defaultCaptionTrackIndex, tracks.len()) }
  return tracks[caption_index] when caption_index != null
  let manual = [track for track in tracks if track.kind != "asr"]
  let audio_id = default_audio?.audioTrackId ?? ""
  let audio_language = audio_id.split(".")[0]
  if audio_language != "" {
    if let found = preferred(manual, audio_language) { return found }
    if let found = preferred(tracks, audio_language) { return found }
  }
  let associated: List[Track] = collect {
    for value in default_audio?.captionTrackIndices ?? [] {
      if let Ok(index) = value.require(Int) {
        yield tracks[index] when index >= 0 and index < tracks.len()
      }
    }
  }
  var asr: Track? = null
  for track in associated + tracks {
    if track.kind == "asr" { asr = track; break }
  }
  if asr != null {
    for track in manual { return track when base(track.languageCode) == base(asr.languageCode) }
    return asr
  }
  let pool = if manual.is_empty() { tracks } else { manual }
  for track in pool { return track when base(track.languageCode) == "en" }
  pool[0]
}
