##! X attachment selection and local file validation.

## A single CDN object.
export enum Format: Str { Jpeg = "jpg", Png = "png", Webp = "webp", Mp4 = "mp4" }

## The selected CDN URL and expected file format.
export type Asset = {url: Str, suffix: Format}

## Fields consumed by the archive renderer and media cache.
export type Post = {id: Str, date: Str, author: Str, text: Str, quote: Str, files: List[Asset]}

pure text_of(post: Any) -> Str {
  let fallback = json.get(post, ["legacy","full_text"], "")
  json.get(post, ["note_tweet","note_tweet_results","result","text"], fallback).require(Str)?
}

## Original photos, video posters and highest bitrate MP4s, including quotes.
export pure decode(post: Any) -> Result[Post, Error] {
  let repost = json.get(post, ["legacy","retweeted_status_result","result"], json.get(post, ["retweeted_status_result","result"], post))
  let content = json.get(repost, ["tweet"], repost)
  let quote = json.get(content, ["quoted_status_result","result"], {})
  let quoted = json.get(quote, ["tweet"], quote)
  var files: List[Asset] = []
  for tweet in [content, quoted] {
    let fallback = json.get(tweet, ["legacy","entities","media"], [])
    for media in json.get(tweet, ["legacy","extended_entities","media"], fallback).require(List[Any])? {
      let photo = json.get(media, ["media_url_https"])?.require(Str)?
      fail "unexpected image origin" unless photo.starts_with("https://pbs.twimg.com/")
      let ext = photo.split("?")[0].split(".")[-1]
      let extension = if ext == "jpeg" { "jpg" } else { ext }
      fail "unexpected image format" unless extension in ["jpg","png","webp"]
      let suffix = extension.require(Format)?
      if json.get(media, ["type"])?.require(Str)? == "photo" {
        files += [Asset(url: photo + f"?format={extension}&name=orig", suffix:)]
      } else {
        files += [Asset(url: photo, suffix:)]
        var best = -1
        var video = ""
        for variant in json.get(media, ["video_info","variants"])?.require(List[Any])? {
          continue unless json.get(variant, ["content_type"], "") == "video/mp4"
          let rate = json.get(variant, ["bitrate"], 0).require(Int)?
          if rate > best {
            best = rate
            video = json.get(variant, ["url"])?.require(Str)?
          }
        }
        fail "missing X video" unless video.starts_with("https://video.twimg.com/")
        files += [Asset(url: video, suffix: .Mp4)]
      }
    }
  }
  Ok(Post(
    id: json.get(post, ["rest_id"])?.require(Str)?,
    date: json.get(post, ["legacy","created_at"])?.require(Str)?,
    author: json.get(content, ["core","user_results","result","core","screen_name"], "unknown").require(Str)?,
    text: text_of(content),
    quote: text_of(quoted),
    files:
  ))
}

## Check the media signature before publishing a download.
export pure valid(data: Bytes, suffix: Format) -> Bool {
  if suffix == .Mp4 { data.len() >= 8 and data[4..8] == b"ftyp" } else if suffix == .Png { data.starts_with(b"\x89PNG") } else if suffix == .Webp { data.len() >= 12 and data[8..12] == b"WEBP" } else { data.starts_with(b"\xff\xd8\xff") }
}

## Derive a filesystem-safe name independent of the remote path.
export pure filename(file: Asset) -> Str {
  bytes.from_text(file.url).sha256().hex() + "." + (match file.suffix { Jpeg => "jpg", Png => "png", Webp => "webp", Mp4 => "mp4" })
}

## Match lib/media.ts for both declared and streamed lengths.
export pure oversized(size: Int) -> Bool {
  size > 16 * 1024 * 1024
}
