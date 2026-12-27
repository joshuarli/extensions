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
  let folder = dir / "parents"
  if folder.exists()? {
    let before = seen.len()
    var unavailable = 0
    for entry in fs.children(folder)? |> sort-by .name {
      continue unless entry.kind == "file" and rx"^[0-9]{1,20}\.json$".matches(entry.name)
      let post = json.read(entry.path)?
      if post == null {
        unavailable += 1
        continue
      }
      let id = json.get(post, ["rest_id"])?.require(Str)?
      if entry.name != f"{id}.json" or json.get(post, ["legacy","user_id_str"], "") != profile.USER {
        eprint f"wrong post or author in {entry.name}"
        exit 1
      }
      continue if id in seen
      seen[id] = true
      print (json.encode(post)?)
    }
    eprint f"{seen.len() - before} additional parents, {unavailable} unavailable"
  }
  let search = dir / "search"
  if search.exists()? {
    let before = seen.len()
    for entry in fs.children(search)? |> sort-by .name {
      continue unless entry.kind == "file" and rx"^[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{4}-[0-9]{2}-[0-9]{2}\.json$".matches(entry.name)
      let sample = profile.window(entry.path.read_text()?, entry.name[..10], entry.name[11..21])?
      for {key, value} in sample.matches {
        continue if key in seen
        seen[key] = true
        print (json.encode(value)?)
      }
    }
    eprint f"{seen.len() - before} additional search posts"
  }
  eprint f"{seen.len()} unique posts"
}
