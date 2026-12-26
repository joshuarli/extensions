use assets
use profile

pure escape(text: Str) -> Str {
  text.replace("&", with: "&amp;").replace("<", with: "&lt;").replace(">", with: "&gt;").replace("\"", with: "&quot;")
}

cli main(dir: Path) {
  print """
<!doctype html><html lang="en"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline';img-src 'self';media-src 'self';base-uri 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>@GeoffreyHuntley · Local archive</title>
<style>
body{font:17px/1.5 system-ui;color:#172734;background:#f5f6f4;max-width:42rem;margin:auto;padding:1rem}
article{content-visibility:auto;contain-intrinsic-size:auto 18rem;background:white;border:1px solid #dde3df;margin:1rem 0;padding:1.2rem;border-radius:12px}
small,footer{color:#425965}p,blockquote{white-space:pre-wrap;overflow-wrap:anywhere}
blockquote{border-left:3px solid #9db6ae;padding-left:1rem;margin:1rem 0}
img,video{display:block;max-width:100%;max-height:32rem;border-radius:8px;margin:auto}
a{color:#126251}
</style>
<h1>@GeoffreyHuntley</h1>
"""
  for tab in profile.FEEDS {
    let feed = profile.operation(tab)
    let head = json.read(dir / f"{feed}.json")?.require(profile.Head)?
    let status = if head.ended { "end observed" } else { "partial" }
    print f"<small>{feed} · {head.page} pages · {status}</small><br>"
  }
  var count = 0
  var missing = 0
  var skipped = 0
  for line in (dir / "posts.ndjson").lines()? {
    let post = assets.decode(json.decode(line)?)?
    let id = escape(post.id)
    let date = escape(post.date)
    let author = escape(post.author)
    print f"<article id=\"{id}\"><small>{date} · @{author}</small><p>{escape(post.text)}</p>"
    let quoted = post.quote
    if quoted != "" { print f"<blockquote>{escape(quoted)}</blockquote>" }
    for file in post.files {
      let src = "media/" + assets.filename(file)
      if (dir / "oversize" / assets.filename(file)).exists()? {
        skipped += 1
        print "<small>Skipped · over 16 MB</small>"
      } else if !(dir / src).exists()? {
        missing += 1
        print "<small>Media pending</small>"
      } else if assets.oversized((dir / src).metadata()?.size) {
        eprint f"{src} exceeds 16 MB"
        exit 1
      } else if file.suffix == .Mp4 {
        print f"<video controls preload=\"none\" src=\"{src}\"></video>"
      } else {
        print f"<a href=\"{src}\"><img loading=\"lazy\" src=\"{src}\" alt=\"Attachment\"></a>"
      }
    }
    print "</article>"
    count += 1
  }
  print f"<footer>{count} posts · {skipped} attachments over 16 MB · {missing} missing attachments</footer></html>"
}
