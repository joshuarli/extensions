##! Save YouTube videos, audio and playlists as media files.

use chapters
use client
use download_args
use formats
use player
use playlist
use tracks
use transfer

const FIELDS: Map[Str] = {title: "title", author: "artist", description: "description", source: "comment"}
const MEDIA = ["mp4", "webm", "m4a"]

pure pad(value: Int, width: Int) -> Str {
  var text = f"{value}"
  while text.count_chars() < width { text = "0" + text }
  text
}

## A file name that every supported filesystem accepts, spelled as yt-dlp spells it.
export pure filename(title: Str, limit: Int) -> Str {
  let flat = rx"[\x00-\x1f\x7f]+".replace(rx"\s+".replace(title, with: " "), with: "")
  let plain = rx"^\.+".replace(flat.translate("\"*:<>?|/\\", "＂＊：＜＞？｜⧸⧹"), with: "").trim()
  var text = if plain == "" { "_" } else if plain.starts_with("-") { "_" + plain } else { plain }
  while text.byte_len() > limit { text = text[..text.count_chars() - 1] }
  text.trim()
}

pure escaped(value: Str) -> Str { rx"([=;#\\\n])".replace(value, with: "\\$1") }

## FFmpeg's metadata file for a video.
export pure tags(details: Map[Str], marks: List[chapters.Chapter], seconds: Int) -> Str {
  var lines = [";FFMETADATA1"]
  for {key, value: name} in FIELDS {
    if key in details { lines += [f"{name}={escaped(details[key])}"] }
  }
  let day = rx"^([0-9]{4})-([0-9]{2})-([0-9]{2})".captures(details.get("published") ?? "")
  if !day.is_empty() { lines += [f"date={day[1]}{day[2]}{day[3]}"] }
  for index, mark in marks {
    let end = if index + 1 < marks.len() { marks[index + 1].start } else { seconds.float() }
    continue when end <= mark.start
    lines += ["[CHAPTER]", "TIMEBASE=1/1000", f"START={(mark.start * 1000.0).floor() ?? 0}", f"END={(end * 1000.0).floor() ?? 0}", f"title={escaped(mark.title)}"]
  }
  lines.join("\n") + "\n"
}

proc ffmpeg(words: List[Str]) -> Result[Unit, Error] {
  let done = process.capture(process.command_argv("ffmpeg", ["ffmpeg", "-nostdin", "-y", "-loglevel", "error", @words])) ?? { |e| fail f"ffmpeg could not start: {e.message}" }
  fail f"ffmpeg failed: {done.stderr.decode_lossy().trim()}" if !done.status.ok
}

proc picture(url: Str?, folder: Path) -> Result[Path?, Error] {
  return null when url == null
  let address = net.parse_url(url) ?? { |_| return null }
  return null unless address.scheme == "https" and (address.host ?? "").ends_with(".ytimg.com")
  let response = net.request({method: "GET", url, timeout: 20s, redirects: 0, fail_status: true, max_body_bytes: 10000000}) ?? { |_| return null }
  let jpeg = response.body.len() > 3 and response.body[0..3].hex() == "ffd8ff"
  return null unless jpeg
  let file = folder / "thumbnail.jpg"
  file.write(response.body)
  file
}

pure original(video: player.Video) -> Str? {
  let spoken = formats.language(video.audio)
  return spoken when spoken != null
  for row in json.get(video.player, ["captions", "playerCaptionsTracklistRenderer", "captionTracks"], []).require(List[tracks.Track]) ?? [] {
    return row.languageCode when row.kind == "asr"
  }
  null
}

# Missing subtitles do not stop a download.
proc subtitles(video: player.Video, folder: Path, name: Str) -> Result[Unit, Error] {
  let track = tracks.pick(video.player, original(video))
  return Ok(()) when track == null or track.baseUrl == null
  match client.subtitles(track.baseUrl ?? "") {
    Ok(text) => {
      let language = rx"[^A-Za-z0-9-]".replace(track.languageCode, with: "")
      (folder / f"{name}.{language}.srt").write_atomic(text)
    }
    Err(e) => eprint f"{video.id}: subtitles are unavailable: {e.message}"
  }
}

proc existing(folder: Path, id: Str, kind: download_args.Kind) -> Result[Path?, Error] {
  return null unless folder.exists()?
  for entry in fs.children(folder)? {
    for extension in MEDIA {
      if entry.name.ends_with(f"[{id}].{extension}") and (extension == "mp4") == (kind == .Video) { return entry.path }
    }
  }
  null
}

type Media = {video: player.Video, audio: Path, film: Path?}

proc gather(id: Str, options: download_args.Options, work: Path) -> Result[Media, Error] {
  let video = player.open(id, if options.kind == .Audio { null } else { options.height })?
  if video.wait > 0 {
    eprint f"{id}: waiting {video.wait}s for the advertisement before the video"
    time.sleep(time.millis(video.wait * 1000))
  }
  work.mkdir(parents: true)?
  let audio = transfer.save(video.audio, work, "audio")?
  let picture_ = video.video
  let film = if picture_ == null { null } else { transfer.save(picture_, work, f"video {formats.height(picture_)}p")? }
  Media(video:, audio:, film:)
}

proc save(id: Str, options: download_args.Options, folder: Path, prefix: Str) -> Result[Path, Error] {
  let found = existing(folder, id, options.kind)?
  if found != null { eprint f"{id}: already saved"; return found }
  let work = folder / f".{id}.download"
  let media = retry [2s, 5s] on (transfer.Transfer.Refused {..}) { gather(id, options, work)? }?
  let video = media.video
  let title = video.details.get("title") ?? id
  let name = prefix + filename(title, 200) + f" [{id}]"
  let meta = work / "metadata.txt"
  meta.write(tags(video.details, video.chapters, video.seconds))
  let sound = media.audio
  let film = media.film
  let webm = "webm" in video.audio.mimeType
  let extension = if options.kind == .Video { "mp4" } else if webm { "webm" } else { "m4a" }
  let staged = work / f"output.{extension}"
  # YouTube labels some original tracks as English.
  let spoken = formats.language(video.audio)
  let label = if spoken == null { [] } else { ["-metadata:s:a:0", f"language={spoken.split("-")[0]}"] }
  if film == null {
    ffmpeg(["-i", sound.display(), "-i", meta.display(), "-map", "0:a", "-map_metadata", "1", "-map_chapters", "1"] + label + ["-c", "copy", staged.display()])?
  } else {
    let cover = picture(video.thumbnail, work)?
    if cover == null { eprint f"{id}: thumbnail is unavailable" }
    let inputs = ["-i", film.display(), "-i", sound.display(), "-i", meta.display()] + (if cover == null { [] } else { ["-i", cover.display()] })
    let maps = ["-map", "0:v", "-map", "1:a", "-map_metadata", "2", "-map_chapters", "2"] + (if cover == null { [] } else { ["-map", "3:v", "-disposition:v:1", "attached_pic"] })
    ffmpeg(inputs + maps + label + ["-c", "copy", "-movflags", "+faststart", staged.display()])?
    subtitles(video, folder, name)?
  }
  let target = folder / f"{name}.{extension}"
  staged.rename(to: target, overwrite: true)
  work.remove()
  target
}

proc root(out: Str?) -> Result[Path, Error] {
  if out != null { return path.absolute(fp"{out}") }
  let base = env.get_or("DL_ROOT", "")?
  path.absolute(if base == "" { fp"{env.get("HOME")?}/.local/share/dl/youtube" } else { fp"{base}/youtube" })
}

proc save_all(id: Str, options: download_args.Options, folder: Path) -> Result[Int, Error] {
  let list = playlist.read(id)?
  let inside = folder / filename(list.title, 200)
  let digits = f"{list.ids.len()}".count_chars()
  let width = if digits < 2 { 2 } else { digits }
  var failed = 0
  for index, item in list.ids {
    eprint f"[{index + 1}/{list.ids.len()}] {item}"
    match save(item, options, inside, pad(index + 1, width) + " - ") {
      Ok(file) => print (file.display())
      Err(e) => { failed += 1; eprint f"{item}: {e.message}" }
    }
  }
  if failed > 0 { eprint f"{failed} of {list.ids.len()} videos were not saved. Run the command again to retry them." }
  if failed > 0 { 1 } else { 0 }
}

## Run the download command and return its exit status.
export proc start(argv: List[Str]) -> Result[Int, Error] {
  let parsed = download_args.parse(argv)
  if let Err(error) = parsed { eprint f"youtube download: {error.message}\nRun `dl youtube download --help` for usage."; return 2 }
  match parsed? {
    download_args.Help => { io.write_stdout(download_args.HELP); return 0 }
    download_args.Run(options) => {
      let folder = root(options.out)?
      let done = match options.target {
        download_args.Playlist(id) => save_all(id, options, folder)
        download_args.Single(id) => match save(id, options, folder, "") {
          Ok(file) => { print (file.display()); Ok(0) }
          Err(e) => Err(e)
        }
      }
      match done {
        Ok(code) => return code
        Err(e) => { eprint f"youtube download failed: {e.message}"; return 1 }
      }
    }
  }
}
