use profile

cli main(dir: Path) {
  var seen: Map[Bool] = {}
  for tab in profile.FEEDS {
    let feed = profile.operation(tab)
    let checkpoint = dir / f"{feed}.json"
    let head = json.read(checkpoint)?.require(profile.Head)?
    let before = seen.len()
    for i in range(head.page) {
      let path = dir / f"{feed}-{i + 1}.json"
      for entry in profile.entries(json.read(path)?)? {
        for post in profile.posts(entry)? {
          let id = json.get(post, ["rest_id"])?.require(Str)?
          continue if id in seen
          seen[id] = true
          print (json.encode(post)?)
        }
      }
    }
    eprint f"{feed} through page {head.page} adds {seen.len() - before} unique posts"
  }
  eprint f"{seen.len()} unique posts"
}
