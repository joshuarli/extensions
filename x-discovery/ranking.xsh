##! Rank project accounts by consistency and evidence.

use records
use collation

type Example = {source_url: Str, text: Str, score: Float, reason: Str}
type Ranked = {account: Map[Any], key: Str, consistency: Float, ratio: Float, score: Float, links: Int}

pure finding(posts: List[records.Post], judgments: Map[records.Judgment], resources: List[records.Resource]) -> Result[Ranked, Error] {
  var feed = 0
  var relevant_feed = 0
  var curates = false
  var authors = false
  var score = 0.0
  var examples: List[Example] = []
  for post in posts {
    let from_feed = post.feed != "profile"
    if from_feed { feed += 1 }
    let judgment = judgments[post.tweet_id]
    continue when judgment.verdict != records.Relevant
    if from_feed { relevant_feed += 1 }
    if post.relationship?.kind == "repost" { curates = true } else { authors = true }
    let weight = judgment.score.require(Float)?
    score += weight
    examples += [Example(source_url: records.source(post), text: records.clip(post.full_text, 200), score: weight, reason: judgment.reason)]
  }
  let best = examples |> sort-by(desc: true) { .score } |> take(3) |> collect
  var unique: Map[Str] = {}
  var first: List[Str] = []
  for resource in resources {
    let key = resource.dedupe_key
    if key not in unique and first.len() < 3 { first += [key] }
    unique[key] = resource.url
  }
  let count = posts.len()
  let n = examples.len()
  let links = unique.len()
  let handle = posts[count - 1].author_handle
  let times = [post.observed_at for post in posts] |> sort() |> collect
  let role = if curates and authors { "both" } else if curates { "curator" } else { "author" }
  let uncertainty = if count < 5 or n < 2 { "thin" } else if count < 15 { "moderate" } else { "low" }
  let sources = if feed == 0 { ["profile"] } else if feed == count { ["feed"] } else { ["feed", "profile"] }
  let ratio = n.float() / count.float()
  let consistency = if feed > 0 { (relevant_feed + 1).float() / (feed + 2).float() } else { (n + 1).float() / (count + 2).float() }
  let total = rx"\.0$".replace(json.encode(score)?, with: "")
  let suffix = if links > 0 { f" and {links} distinct resource links." } else { "." }
  let reason = if n == 0 { "No relevant posts in the examined sample." } else {
    f"Ranked by {n} relevant posts of {count} (score {total}, ratio {ratio.format(precision: 2)}, consistency {consistency.format(precision: 2)}){suffix}"
  }
  let account: Map[Any] = {
    author_id: posts[0].author_id, handle, role, posts_examined: count, relevant_posts: n,
    relevant_ratio: ratio, consistency, sample_sources: sources, score, resource_links: links,
    link_examples: [unique[key] for key in first], examples: best, first_seen: times[0], last_seen: times[count - 1],
    uncertainty, reason, version: "accounts-3",
  }
  Ranked(account:, key: collation.key(handle)?, consistency:, ratio:, score:, links:)
}

## Derive evidence from all versions selected for this run, preferring feed consistency.
export pure accounts(posts: List[records.Post], topics: List[records.Judgment], links: List[records.Resource]) -> Result[List[Map[Any]], Error] {
  var judgments: Map[records.Judgment] = {}
  var groups: Map[List[records.Post]] = {}
  var authors: Map[Str] = {}
  var resources: Map[List[records.Resource]] = {}
  for item in topics { judgments[item.tweet_id] = item }
  for post in posts {
    authors[post.tweet_id] = post.author_id
    groups[post.author_id] = (groups.get(post.author_id) ?? []) + [post]
  }
  for link in links {
    let id = authors[link.source_tweet_id]
    resources[id] = (resources.get(id) ?? []) + [link]
  }
  let rows = [finding(groups[id], judgments, resources.get(id) ?? [])? for id in groups.keys()]
  rows |> sort-by { .key } |> sort-by(desc: true) { .links } |> sort-by(desc: true) { .score } |> sort-by(desc: true) { .ratio } |> sort-by(desc: true) { .consistency } |> map { .account } |> collect
}
