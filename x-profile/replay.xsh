use assets
use profile

let runtime = applet.current_exe()?
tempdir dir {
  let body = """
    {"data":{"user":{"result":{"timeline":{"timeline":{"instructions":[
      {"type":"TimelineAddEntries","entries":[{"content":{"entryType":"TimelineTimelineItem","itemContent":{"itemType":"TimelineTweet","tweet_results":{"result":{
        "rest_id":"100","legacy":{"created_at":"today","user_id_str":"14961859","full_text":"<script>alert(1)</script>","entities":{"media":[{"type":"photo","media_url_https":"https://pbs.twimg.com/test.jpg"}]}}
      }}}}}]},
      {"type":"TimelineTerminateTimeline","direction":"Bottom"}
    ]}}}}}}
  """
  for tab in profile.FEEDS {
    let feed = profile.operation(tab)
    (dir / f"{feed}-1.json").write(body)
    (dir / f"{feed}-2.json").write("uncommitted")
    (dir / f"{feed}.json").write(json.encode(profile.Head(page: 1, cursor: "", ended: true))?)
  }
  let raw = run.text $runtime x-profile/export.xsh -- $dir
  exit 1 unless raw.trim().lines().len() == 1
  let post = assets.decode(json.decode(raw)?)?
  exit 1 unless post.id == "100" and post.files.len() == 1
  (dir / "posts.ndjson").write(raw)
  let pending = run.status $runtime x-profile/media.xsh -- $dir 0
  exit 1 unless pending.exit_code()? == 1
  let manifest = dir / "assets.ndjson"
  exit 1 unless json.get(json.read(manifest)?, ["outcome"])? == "pending"
  (dir / "oversize" / assets.filename(post.files[0])).write("16777217")
  run $runtime x-profile/media.xsh -- $dir 0
  exit 1 unless json.get(json.read(manifest)?, ["outcome"])? == "oversize"
  let html = run.text $runtime x-profile/render.xsh -- $dir
  exit 1 unless "&lt;script&gt;" in html and "<script>" not in html and "https://" not in html and "Skipped" in html
}
