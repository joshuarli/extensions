use assets
use profile

let runtime = applet.current_exe()?
tempdir dir {
  let body = """
    {"data":{"user":{"result":{"timeline":{"timeline":{"instructions":[
      {"type":"TimelineAddEntries","entries":[{"content":{"entryType":"TimelineTimelineItem","itemContent":{"itemType":"TimelineTweet","tweet_results":{"result":{
        "rest_id":"100","legacy":{"in_reply_to_user_id_str":"14961859","in_reply_to_status_id_str":"99","created_at":"today","user_id_str":"14961859","full_text":"<script>alert(1)</script>","entities":{"media":[{"type":"photo","media_url_https":"https://pbs.twimg.com/test.jpg"}]}}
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
  let parents = dir / "parents"
  parents.mkdir()
  (parents / "100.json").write(raw)
  (parents / "101.json").write("""{"rest_id":"101","legacy":{"user_id_str":"14961859"}}""")
  (parents / "102.json").write("null")
  let enriched = run.text $runtime x-profile/export.xsh -- $dir
  exit 1 unless enriched.trim().lines().len() == 2
  let search = dir / "search"
  search.mkdir()
  let url = "https://x.com/i/api/graphql/test/SearchTimeline?variables=%7B%22rawQuery%22%3A%22from%3AGeoffreyHuntley%20since%3A2022-03-09%20until%3A2022-03-10%22%2C%22product%22%3A%22Latest%22%7D"
  let instructions = json.get(json.decode(body.replace("100", with: "103"))?, ["data","user","result","timeline","timeline","instructions"])?
  let result = json.encode({data: {search_by_raw_query: {search_timeline: {timeline: {instructions}}}}})?
  (search / "2022-03-09_2022-03-10.json").write(json.encode({url, body: result})?)
  let recovered = run.text $runtime x-profile/export.xsh -- $dir
  assert recovered.trim().lines().len() == 3 and "103" in recovered
  let post = assets.decode(json.decode(raw)?)?
  exit 1 unless post.id == "100" and post.files.len() == 1
  (dir / "posts.ndjson").write(raw)
  let driver = dir / "observe"
  driver.write(f"#!{runtime}\n" + p"x-profile/fixtures/browser.xsh".read_text()?, mode: 0o700)
  env ({PATH: dir.display()}) {
    run $runtime x-profile/download.xsh -- $dir $driver offline TweetDetail 1
    exit 1 unless (parents / "99.json").exists()? and !(parents / "98.json").exists()?
    run $runtime x-profile/download.xsh -- $dir $driver offline TweetDetail 5
    exit 1 unless (parents / "98.json").exists()? and !(parents / "97.json").exists()?
    let refused = run.capture --text $runtime x-profile/download.xsh -- $dir $driver offline TweetDetail 5
    exit 1 if refused.status.ok or "HTTP 429" not in refused.stderr or (parents / "97.json").exists()?
  }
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
