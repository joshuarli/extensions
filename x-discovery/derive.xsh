##! Build project judgments and reuse compatible account rankings.

use records
use canonical
use report
use links
use topic
use ranking

## Decoded project and its cache identity.
export type Config = {project: topic.Project, hosts: List[Str], version: Str}

## Validate settings and construct the TypeScript project version.
export proc config(raw: Any) -> Result[Config, Error] {
  let project = topic.project(raw)?
  let hosts = json.get(raw, ["resource_hosts"])?.require(List[Str])?
  let fields: List[Any] = [json.get(raw, ["topic_terms"])?, json.get(raw, ["negative_terms"], []), project.threshold, hosts]
  let digest = bytes.from_text(canonical.encode(fields)?).sha256().hex()
  Config(project:, hosts:, version: project.id + "-" + digest[..8])
}

pure identity(post: records.Post) -> Result[Str, Error] {
  let keys = [post.tweet_id, post.author_id, post.author_handle, post.full_text]
  let parts = [json.encode(key)? for key in keys]
  let urls = [json.encode(link, field_order: ["url", "display_url"])? for link in post.urls]
  let kind = json.encode(post.relationship?.kind ?? "original")?
  "[" + parts.join(",") + ",[" + urls.join(",") + "]," + kind + "]"
}

proc classify(post: records.Post, cfg: Config) -> Result[records.Judgment, Error] {
  let result = topic.classify(post.full_text, cfg.project)?
  let verdict = match result.verdict {
    topic.Relevant => records.Relevant
    topic.Unrelated => records.Unrelated
    topic.InsufficientEvidence => records.Insufficient
  }
  records.Judgment(tweet_id: post.tweet_id, verdict:, score: result.score, matched_terms: result.matched_terms, penalized_terms: result.penalized_terms, reason: result.reason, version: cfg.version)
}

proc read_cache(db: SqliteDb, key: Str, version: Str) -> Result[List[Any]?, Error] {
  let rows = db.query("SELECT json FROM derivations WHERE input_hash = ? AND version = ?", [key, version])?.rows
  if rows.is_empty() { return null }
  let parsed = json.decode(rows[0][0].require(Str)?)
  if parsed is Err(_) { return null }
  let accounts = parsed?.require(List[Any])
  if accounts is Err(_) or report.validate(accounts?) is Err(_) { return null }
  accounts?
}

## Publish evidence for the current snapshot and report the cache decision.
export proc rebuild(out: Path, cfg: Config, check_links: Bool) -> Result[Str, Error] {
  let posts = records.posts(out)?
  let judgments = [classify(post, cfg)? for post in posts]
  let resources: List[records.Resource] = collect {
    for post in posts {
      for link in links.extract(post, cfg.hosts)? { yield link }
    }
  }
  let input = json.encode([identity(post)? for post in posts])?
  let key = bytes.from_text(input).sha256().hex()[..16]
  let version = cfg.version + "/accounts-3/derivation-2"
  let db = sqlite.open(out / "discovery.db", mode: .ReadWrite)?
  defer { db.close() }
  let cached = read_cache(db, key, version)?
  var accounts: List[Any] = []
  if cached != null {
    accounts = cached
  } else {
    for item in ranking.accounts(posts, judgments, resources)? { accounts += [item] }
    let stamp = time.format_ms(time.now(), "%Y-%m-%dT%H:%M:%SZ", utc: true)?
    let _ = db.execute("INSERT OR REPLACE INTO derivations (input_hash, version, json, created_at) VALUES (?, ?, ?, ?)", [key, version, canonical.encode(accounts)?, stamp])?
  }
  records.publish(out / "topics.json", canonical.encode(judgments)? + "\n")
  records.publish(out / "links.json", json.encode(resources, pretty: true)? + "\n")
  records.publish(out / "accounts.json", canonical.encode(accounts)? + "\n")
  var suffix = ""
  if check_links {
    let checks = links.check(resources, cfg.hosts)?
    records.publish(out / "link-checks.json", json.encode(checks, pretty: true)? + "\n")
    suffix = f" linkChecks={checks.len()}"
  }
  f"posts={posts.len()} topics={judgments.len()} links={resources.len()} accounts={accounts.len()} cached={cached != null}{suffix}"
}
