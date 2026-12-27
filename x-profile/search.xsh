use profile

proc midnight(date: Str) -> Result[Int] {
  let fields = date.split("-")
  time.from_calendar(fields[0] as Int, fields[1] as Int, fields[2] as Int, utc: true)
}

cli main(dir: Path, driver: Str, control: Str, since: Str, end_date: Str) {
  let date = rx"^[0-9]{4}-[0-9]{2}-[0-9]{2}$"
  exit 2 unless date.matches(since) and date.matches(end_date) and since < end_date
  exit 2 unless midnight(end_date)? - midnight(since)? <= 31 * 86400 * 1000000000
  let lock = fs.lock(dir / "search.lock", nonblocking: true)?
  let query = f"from:GeoffreyHuntley since:{since} until:{end_date}"
  let path = "search?q=" + query.replace(":", with: "%3A").replace(" ", with: "%20") + "&src=typed_query&f=live"
  let folder = dir / "search"
  folder.mkdir()
  let dest = folder / f"{since}_{end_date}.json"
  let url = "https://x.com/" + path
  let raw = if dest.exists()? { dest.read_text()? } else {
    run.text $driver $control https://x.com $url /SearchTimeline --response
  }
  let sample = profile.window(raw, since, end_date)?
  var known: Map[Bool] = {}
  for line in (dir / "posts.ndjson").lines()? {
    known[json.get(json.decode(line)?, ["rest_id"])?.require(Str)?] = true
  }
  var added = 0
  for {key, value} in sample.matches {
    continue if key in known
    print f"new {key}"
    added += 1
  }
  if !dest.exists()? { dest.write_atomic(raw) }
  print f"{since} through {end_date} exclusive, {sample.matches.len()} matches, {added} new, ended {sample.ended}"
}
