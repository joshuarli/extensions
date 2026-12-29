##! Shared discovery formats and the latest version of each post.

type Link = {url: Str, display_url: Str}
type Relationship = {kind: Str, source_tweet_id: Str?, source_handle: Str?}
## Fields used in the feed and profile views.
export type Post = {tweet_id: Str, author_id: Str, author_handle: Str, author_name: Str?, created_at: Str, full_text: Str, lang: Str, urls: List[Link], favorite_count: Int, retweet_count: Int, relationship: Relationship?, entry_id: Str?, feed: Str?, observed_at: Str}
## Persisted topic classifications.
export enum Verdict: Str { Relevant = "relevant", Unrelated = "unrelated", Insufficient = "insufficient_evidence" }
## Persisted topic evidence.
export type Judgment = {tweet_id: Str, verdict: Verdict, score: Any, matched_terms: List[Str], penalized_terms: List[Str]?, reason: Str, version: Str}
## Where a resource URL was observed.
export enum Association: Str { Entity = "entity", Text = "text" }
## A resource URL with its post attribution.
export type Resource = {url: Str, host: Str, dedupe_key: Str, source_tweet_id: Str, association: Association, display_url: Str}

## Source link in reports and the ledger.
export pure source(post: Post) -> Str {
  f"https://x.com/{post.author_handle}/status/{post.tweet_id}"
}

## Stream bounded batches inside a single SQLite snapshot.
export proc posts(out: Path) -> Result[List[Post], Error] {
  let db = sqlite.open(out / "discovery.db", mode: .ReadOnly)?
  defer { db.close() }
  db.begin()
  var seen: Map[Bool] = {}
  var offset = 0
  let result: List[Post] = collect {
    while true {
      let rows = db.query("SELECT json FROM posts ORDER BY observed_at DESC LIMIT 64 OFFSET ?", [offset])?.rows
      for row in rows {
        let post = json.decode(row[0].require(Str)?)?.require(Post)?
        continue when post.tweet_id in seen
        seen[post.tweet_id] = true
        yield post
      }
      break when rows.len() < 64
      offset += rows.len()
    }
  }
  db.commit()
  result
}

## Replace a derived file with the same mode as the original CLI.
export proc publish(path: Path, content: Str) {
  path.parent().mkdir(parents: true)?
  let root = fs.open_root(path.parent())?
  let name: RelPath = fp"{path.name()}".require()?
  root.write_atomic(name, content, mode: 0o644.clear_bits(fs.umask()?))
}

## Bound excerpts by UTF-16 code units without splitting a surrogate pair.
export pure clip(text: Str, limit: Int) -> Str {
  var used = 0
  var length = 0
  for ch in text {
    used += if (ch.ord() ?? 0) > 65535 { 2 } else { 1 }
    break when used > limit
    length += 1
  }
  text[..length]
}

## Initialize tables used by offline commands even before the first collection.
export proc initialize(out: Path) {
  out.mkdir(parents: true)?
  let db = sqlite.open(out / "discovery.db")?
  defer { db.close() }
  let _ = db.execute("CREATE TABLE IF NOT EXISTS runs (run_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, feed TEXT NOT NULL, started_at TEXT NOT NULL, ended_at TEXT, stop_reason TEXT, budget_pages INTEGER NOT NULL)")?
  let _ = db.execute("CREATE TABLE IF NOT EXISTS posts (tweet_id TEXT NOT NULL, hash TEXT NOT NULL, json TEXT NOT NULL, observed_at TEXT NOT NULL, PRIMARY KEY(tweet_id,hash))")?
  let _ = db.execute("CREATE TABLE IF NOT EXISTS derivations (input_hash TEXT NOT NULL, version TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(input_hash,version))")?
}
