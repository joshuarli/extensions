##! Choose media streams from YouTube player data.

type AudioTrack = {id: Str?, audioIsDefault: Bool?}
type Color = {transferCharacteristics: Str?}
## One adaptive stream offered by the player.
export type Format = {itag: Int, mimeType: Str, url: Str?, signatureCipher: Str?, contentLength: Str?, lastModified: Str?, qualityLabel: Str?, fps: Int?, bitrate: Int?, audioQuality: Str?, audioTrack: AudioTrack?, isDrc: Bool?, colorInfo: Color?}

## Decode the separate audio and video streams.
export pure decode(player: Any) -> Result[List[Format], Error] {
  let rows = json.get(player, ["streamingData", "adaptiveFormats"], []).require(List[Format])?
  [row for row in rows if (row.contentLength ?? "") != ""]
}

pure query(text: Str, name: Str) -> Str {
  let url = net.parse_url("https://cipher.invalid/?" + text) ?? { |_| return "" }
  for param in url.params { return param.value when param.name == name }
  ""
}

## A field of the encoded signature, when the stream has one.
export pure cipher(format: Format, name: Str) -> Str { query(format.signatureCipher ?? "", name) }

## The stream address before any challenge is solved.
export pure address(format: Format) -> Str { format.url ?? cipher(format, "url") }

## The nominal height: YouTube's label names the short side of a vertical video.
export pure height(format: Format) -> Int {
  let parts = rx"^([0-9]+)p".captures(format.qualityLabel ?? "")
  if parts.is_empty() { 0 } else { parts[1].parse_int() ?? 0 }
}

pure codec_rank(format: Format, order: List[Str]) -> Int {
  for index, name in order { return order.len() - index when name in format.mimeType }
  0
}

# AI-upscaled streams carry sr=1 in their tags.
pure upscaled(format: Format) -> Bool { rx"[?&]xtags=[^&]*(?:sr%3D1|sr=1)".matches(address(format)) }

pure video_rank(format: Format) -> Int {
  let transfer = format.colorInfo?.transferCharacteristics ?? ""
  let hdr = if "2084" in transfer or "B67" in transfer { 1 } else { 0 }
  (((height(format) * 1000 + (format.fps ?? 0)) * 10 + hdr) * 10 + codec_rank(format, ["av01", "vp09.02", "vp9", "avc1"])) * 1000000000 + (format.bitrate ?? 0)
}

pure audio_rank(format: Format) -> Int {
  let original = if format.audioTrack == null or format.audioTrack?.audioIsDefault == true { 1 } else { 0 }
  let plain = if format.isDrc == true { 0 } else { 1 }
  let quality = match format.audioQuality ?? "" {
    "AUDIO_QUALITY_HIGH" => 3
    "AUDIO_QUALITY_MEDIUM" => 2
    "AUDIO_QUALITY_LOW" => 1
    else => 0
  }
  (((original * 10 + quality) * 10 + plain) * 10 + codec_rank(format, ["opus", "mp4a"])) * 1000000000 + (format.bitrate ?? 0)
}

## The best video stream no taller than the limit: resolution, then frame rate, HDR and codec.
export pure video(rows: List[Format], limit: Int) -> Format? {
  let fits = [row for row in rows if row.mimeType.starts_with("video/") and height(row) > 0 and height(row) <= limit and !upscaled(row)]
  let ranked = fits |> sort-by(desc: true) { |row| video_rank(row) }
  if ranked.is_empty() { null } else { ranked[0] }
}

## The best audio stream in the original language.
export pure audio(rows: List[Format]) -> Format? {
  let ranked = [row for row in rows if row.mimeType.starts_with("audio/")] |> sort-by(desc: true) { |row| audio_rank(row) }
  if ranked.is_empty() { null } else { ranked[0] }
}

## The spoken language of an audio stream, when the video has several.
export pure language(format: Format) -> Str? {
  let id = format.audioTrack?.id ?? ""
  if id == "" { null } else { id.split(".")[0] }
}
