use download
use download_args
use formats
use player
use playlist
use solver
use transfer

const ID = "dQw4w9WgXcQ"
const LINK = "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
const MEDIA = "https://rr1.googlevideo.com/videoplayback?id="
const API = "https://www.youtube.com/youtubei/v1/"

type Header = {name: Str, value: Str}
type Response = {status: Int, reason: Str, headers: List[Header], url: Str, effective_url: Str, redirect_count: Int, body: Bytes, bytes: Int, truncated: Bool}
pure response(url: Str, status: Int, data: Str) -> Response {
  let body = bytes.from_text(data)
  Response(status:, reason: "", headers: [], url:, effective_url: url, redirect_count: 0, body:, bytes: body.len(), truncated: false)
}

pure film(itag: Int, label: Str, fps: Int, codec_: Str) -> Map[Any] {
  {itag, mimeType: f"video/mp4; codecs=\"{codec_}\"", url: MEDIA + f"{itag}", contentLength: "6", lastModified: "7", qualityLabel: label, fps, bitrate: 1}
}
pure sound(itag: Int, mime: Str, quality: Str) -> Map[Any] {
  {itag, mimeType: mime, url: MEDIA + f"{itag}", contentLength: "6", lastModified: "7", audioQuality: "AUDIO_QUALITY_" + quality, bitrate: 1}
}
pure offer(rows: List[Map[Any]]) -> Any { {playabilityStatus: {status: "OK"}, videoDetails: {videoId: ID, title: "A/B: test", author: "Someone", lengthSeconds: "60"}, streamingData: {adaptiveFormats: rows}} }

test download_arguments {
  let audio = download_args.parse([LINK + "&list=PL123", "--audio", "--out=x"])?
  if let .Run(options) = audio {
    if let download_args.Single(id) = options.target { assert id == ID } else { fail "expected one video" }
    assert options.kind == .Audio
    assert options.out == "x"
    assert options.height == 1080
  } else { fail "expected options" }
  for argv in [[LINK + "&list=PL123", "--playlist"], ["https://www.youtube.com/playlist?list=PL123"]] {
    if let .Run(options) = download_args.parse(argv)? {
      if let download_args.Playlist(id) = options.target { assert id == "PL123" } else { fail "expected a playlist" }
    } else { fail "expected options" }
  }
  for argv in [["https://example.com/watch?v=dQw4w9WgXcQ"], [LINK, "--playlist"], [LINK, LINK], [LINK, "--audio", "--audio"], [LINK, "--audio=yes"], [LINK, "--max-height", "tall"], [LINK, "--out"], [LINK, "--out", "--audio"], [LINK, "--format=srt"], ["https://youtu.be/../../etc"]] {
    assert download_args.parse(argv) is Err(_), argv.join(" ")
  }
}

test video_choice_prefers_resolution_then_rate_then_codec {
  let rows = formats.decode(offer([film(137, "1080p", 30, "avc1.640028"), film(399, "1080p", 30, "av01.0.08M.08"), film(248, "1080p", 30, "vp9"), film(298, "720p60", 60, "avc1.4d4020"), film(401, "2160p", 30, "av01.0.12M.08")]))?
  assert formats.video(rows, 1080)?.itag == 399
  assert formats.video(rows, 720)?.itag == 298
  assert formats.video(rows, 4320)?.itag == 401
  assert formats.video(rows, 360) == null
}

test a_vertical_video_is_measured_by_its_short_side {
  var tall = film(399, "1080p", 30, "av01.0.08M.08")
  tall["height"] = 1920
  tall["width"] = 1080
  assert formats.video(formats.decode(offer([tall]))?, 1080)?.itag == 399
}

test audio_choice_keeps_the_original_language {
  var dubbed = sound(251, "audio/webm; codecs=\"opus\"", "MEDIUM")
  dubbed["audioTrack"] = {id: "en-US.10", audioIsDefault: false}
  dubbed["bitrate"] = 900
  var original = sound(140, "audio/mp4; codecs=\"mp4a.40.2\"", "MEDIUM")
  original["audioTrack"] = {id: "fr-FR.4", audioIsDefault: true}
  var level = sound(251, "audio/webm; codecs=\"opus\"", "MEDIUM")
  level["audioTrack"] = {id: "fr-FR.4", audioIsDefault: true}
  level["isDrc"] = true
  let chosen = formats.audio(formats.decode(offer([dubbed, original, level]))?)
  if chosen == null { fail "expected an audio stream" }
  assert chosen.itag == 140
  assert formats.language(chosen) == "fr-FR"
}

test challenges_are_put_into_the_address {
  var locked = sound(251, "audio/webm", "MEDIUM")
  locked["url"] = null
  locked["signatureCipher"] = "s=ab%3Dc&sp=sig&url=https%3A%2F%2Frr1.googlevideo.com%2Fvideoplayback%3Fsn%3Dabc%26n%3Dabc%26x%3D1"
  let rows = formats.decode(offer([locked]))?
  let answers = json.decode("""{"type": "result", "responses": [{"type": "result", "data": {"abc": "SOLVED"}}, {"type": "result", "data": {"ab=c": "c=ba"}}]}""")?
  assert solver.solved(rows, answers)?[0].url == "https://rr1.googlevideo.com/videoplayback?sn=abc&n=SOLVED&x=1&sig=c%3Dba"
  assert solver.solved(rows, {type: "result", responses: [{type: "error", error: "no"}, {type: "error", error: "no"}]}) is Err(_)
}

test a_changed_solver_script_is_refused { |ctx|
  let dir = test.temp_dir(ctx, name: "cache")?
  test.mock(ctx, "net.request", {method: "GET"}, Ok(response("https://github.com/", 200, "process.exit(0)")))
  env ({XDG_CACHE_HOME: dir.display()}) {
    assert solver.unlock(formats.decode(offer([sound(251, "audio/webm", "MEDIUM")]))?, "") is Err(_)
  }
  assert !(dir / "dl").exists()?
}

test media_comes_only_from_youtube {
  assert transfer.media_url(MEDIA + "1")
  for url in ["http://rr1.googlevideo.com/a", "https://googlevideo.com.evil.test/a", "https://user@rr1.googlevideo.com/a", "file:///etc/passwd", ""] { assert !transfer.media_url(url) }
}

test file_names_are_safe {
  assert download.filename("../a/b: \"c\"?\n", 200) == "⧸a⧸b： ＂c＂？"
  assert download.filename("-rf", 200) == "_-rf"
  assert download.filename("...", 200) == "_"
  assert download.filename("é".repeat(300)?, 200).byte_len() == 200
}

test tags_escape_text_and_bound_chapters {
  let text = download.tags({title: "a=b;c\nd", published: "2017-12-11T00:00:00-08:00"}, [{title: "One", start: 0.0}, {title: "Two", start: 30.5}], 60)
  assert "title=a\\=b\\;c\\\nd\n" in text
  assert "date=20171211" in text
  assert "START=0\nEND=30500\ntitle=One" in text
  assert "START=30500\nEND=60000\ntitle=Two" in text
}

test advertisement_wait_counts_only_what_comes_first {
  let advert = {instreamVideoAdRenderer: {skipOffsetMilliseconds: 5000, playerVars: "a=1&length_seconds=30"}}
  let whole = {instreamVideoAdRenderer: {playerVars: "length_seconds=15"}}
  let start = {adPlacementRenderer: {config: {adPlacementConfig: {kind: "AD_PLACEMENT_KIND_START"}}, renderer: advert}}
  let middle = {adPlacementRenderer: {config: {adPlacementConfig: {kind: "AD_PLACEMENT_KIND_MILLISECONDS"}}, renderer: whole}}
  let slot = {adSlotRenderer: {adSlotMetadata: {triggerEvent: "SLOT_TRIGGER_EVENT_BEFORE_CONTENT"}, fulfillmentContent: whole}}
  assert player.advertisement({adPlacements: [start, middle]}) == 5
  assert player.advertisement({adPlacements: [start], adSlots: [slot]}) == 20
  assert player.advertisement({}) == 0
}

test playlist_pages_are_followed { |ctx|
  let browse = API + "browse?prettyPrint=false"
  let item = {lockupViewModel: {contentId: ID, contentType: "LOCKUP_CONTENT_TYPE_VIDEO"}}
  let more = {continuationItemViewModel: {continuationCommand: {innertubeCommand: {continuationCommand: {token: "next"}}}}}
  let older = {playlistVideoRenderer: {videoId: "aqz-KE-bpKQ"}}
  test.mock(ctx, "net.request", {url: browse}, Ok(response(browse, 200, json.encode({metadata: {playlistMetadataRenderer: {title: "Mix"}}, contents: {item, more}})?)))
  test.mock(ctx, "net.request", {url: browse}, Ok(response(browse, 200, json.encode({items: [older]})?)))
  let found = playlist.read("PL123")?
  assert found.title == "Mix"
  assert found.ids == [ID, "aqz-KE-bpKQ"]
}

type Context = {core_dir: Path, file: Path, name: Str, temp_root: Path, xsh_bin: Path}
proc mock_players(ctx: Context, data: Any) -> Result[Unit, Error] {
  let url = API + "player?prettyPrint=false"
  test.mock(ctx, "net.request", {url}, Ok(response(url, 200, json.encode({responseContext: {visitorData: "visitor"}})?)))
  test.mock(ctx, "net.request", {url}, Ok(response(url, 200, json.encode(data)?)))
  let next = API + "next?prettyPrint=false"
  test.mock(ctx, "net.request", {url: next}, Ok(response(next, 200, "{}")))
}

test a_refused_partial_download_continues_and_is_published_once { |ctx|
  let dir = test.temp_dir(ctx, name: "media")?
  let bin = dir / "bin"
  bin.mkdir()
  # Joins the inputs, so the test can see which bytes reached FFmpeg.
  (bin / "ffmpeg").write("""#!/bin/sh
for last; do :; done
: > "$last"
while [ $# -gt 0 ]; do
  if [ "$1" = -i ]; then case $2 in *.part) cat "$2" >> "$last" ;; esac; fi
  shift
done
""", mode: 0o755)
  let data = offer([film(399, "1080p", 30, "av01"), sound(251, "audio/webm; codecs=\"opus\"", "MEDIUM")])
  let work = dir / f"out/.{ID}.download"
  work.mkdir(parents: true)?
  (work / "251-7-6.part").write("aud")
  mock_players(ctx, data)?
  test.mock(ctx, "net.request", {url: MEDIA + "251"}, Ok(response(MEDIA + "251", 403, "")))
  mock_players(ctx, data)?
  test.mock(ctx, "net.request", {url: MEDIA + "251", headers: [Header(name: "Range", value: "bytes=3-5")]}, Ok(response(MEDIA + "251", 206, "io!")))
  test.mock(ctx, "net.request", {url: MEDIA + "399", headers: [Header(name: "Range", value: "bytes=0-5")]}, Ok(response(MEDIA + "399", 206, "video!")))
  let path_ = bin.display() + ":/usr/bin:/bin"
  env ({PATH: path_}) {
    assert download.start([LINK, "--out", (dir / "out").display()])? == 0
    # A second run finds the file and sends no request.
    assert download.start([LINK, "--out", (dir / "out").display()])? == 0
  }
  let file = dir / f"out/A⧸B： test [{ID}].mp4"
  assert file.read_text()? == "video!audio!"
  assert !work.exists()?
}

test refusals_are_reported { |ctx|
  mock_players(ctx, {playabilityStatus: {status: "LOGIN_REQUIRED", reason: "Private video"}})?
  let dir = test.temp_dir(ctx, name: "refused")?
  assert download.start([LINK, "--out", dir.display()])? == 1
  assert (fs.children(dir)? |> count()) == 0
}
