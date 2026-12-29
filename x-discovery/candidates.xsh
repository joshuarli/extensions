##! Seed the project from local bookmark and likes exports.

use records
use collation

type Author = {user_id: Str, screen_name: Str, name: Str?}
type Entry = {tweet_id: Str, full_text: Str?, author: Author?}
type Candidate = {author_id: Str, handle: Str, sources: List[Str], posts: Int, examples: List[Str]}
type Ranked = {account: Candidate, key: Str}

## Count posts per author, retaining three excerpts and each source once.
export proc bootstrap(root: Path, out: Path) -> Result[Int, Error] {
  guard root.is_dir()? else { fail f"Expected an archive directory at {root}." }
  var authors: Map[Candidate] = {}
  for source in ["bookmarks", "likes"] {
    for dir in root.glob(f"{source}-*")? {
      continue when !dir.is_dir()?
      let file = dir / f"{source}.json"
      let data = json.read(file)
      if let Err(e) = data { fail f"Could not read archive {file}: {e.message}" }
      let posts = json.get(data?, [source], null).require(List[Any]) ?? []
      for raw in posts {
        let entry = raw.require(Entry) ?? null
        continue when entry == null
        let author = entry.author
        continue when author == null
        let id = author.user_id
        let previous = authors.get(id) ?? Candidate(author_id: id, handle: author.screen_name, sources: [], posts: 0, examples: [])
        var sources = previous.sources
        if source not in sources { sources += [source] }
        var examples = previous.examples
        let text = entry.full_text ?? ""
        if text != "" and examples.len() < 3 { examples += [records.clip(text, 200)] }
        authors[id] = Candidate(author_id: id, handle: previous.handle, sources:, posts: previous.posts + 1, examples:)
      }
    }
  }
  let ranked = [Ranked(account: a, key: collation.key(a.handle)?) for a in authors.values()]
  let sorted = ranked |> sort-by { .key } |> sort-by(desc: true) { .account.posts } |> collect
  let result = [row.account for row in sorted]
  records.publish(out / "candidates.json", json.encode(result, pretty: true)? + "\n")
  result.len()
}
