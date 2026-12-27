##! Oedo vendor evidence, scoring and ranking.

use store

const SHOP_TERMS = rx"(?i)\b(antique[s]?|antiquer|dealer|vintage|curio|bric.?a.?brac|gallery|boutique|antique shop|antique store|japanese antiques|fine art|collectibles|old tools|folk craft|mingei)\b"
const SHOP_TERMS_JA = rx"(骨董|古道具|古物|古美術|アンティーク|骨董品|店主|商い|古書|木工|民芸|茶道具|工芸)"
const MARKET_TERMS = rx"(?i)(大江戸骨董市|oedo\s+antique\s+market|oedo\s+market|骨董市)"
const BOOTH = rx"(?:loc(?:ation)?\s*[:：]?\s*)?([A-Za-z]\s?\d{1,2}\s?[-−–]\s?\d{1,2})"

## One vendor's collected evidence.
export type VendorEvidence = {post_count: Int, total_likes: Float, reasons: List[Str], booths: List[Str], hashtags: List[Str], sample_captions: List[Str]}
## One repeatedly mentioned account candidate.
export type MentionCandidate = {username: Str, count: Int, captions: List[Str]}

proc unique(values: List[Str]) -> List[Str] {
  var seen: Map[Bool] = {}
  var out: List[Str] = []
  for value in values {
    if value not in seen {
      seen[value] = true
      out += [value]
    }
  }
  out
}

proc take(values: List[Str], limit: Int) -> List[Str] {
  if limit <= 0 { return [] }
  if values.len() <= limit { return values }
  values[..limit]
}

proc whitespace_collapsed(text: Str) -> Str {
  rx"\s+".replace(text, with: " ")
}

## Collect the evidence for one account from the research posts.
export proc collect_evidence(posts: List[store.Post], username: Str) -> VendorEvidence {
  var reasons: List[Str] = []
  var booths: List[Str] = []
  var hashtags: List[Str] = []
  var sample_captions: List[Str] = []
  var shop_mentions = 0
  var market_mentions = 0
  var japanese_names = 0
  var post_count = 0
  var total_likes = 0.0
  for post in posts {
    if post.author.username != username { continue }
    post_count += 1
    total_likes += post.like_count
    let caption = post.caption ?? ""
    let full_name = post.author.full_name ?? ""
    let text = caption + "\n" + full_name
    if SHOP_TERMS.matches(text) or SHOP_TERMS_JA.matches(text) { shop_mentions += 1 }
    if MARKET_TERMS.matches(text) { market_mentions += 1 }
    if SHOP_TERMS_JA.matches(full_name) { japanese_names += 1 }
    for hashtag in post.hashtags { hashtags += [hashtag] }
    let captured = BOOTH.captures(text)
    if captured.len() > 1 and captured[1] != "" {
      booths += [rx"\s".replace(captured[1], with: "")]
    }
    if post.caption != null and post.caption != "" and sample_captions.len() < 3 {
      sample_captions += [store.truncate_js(whitespace_collapsed(post.caption ?? ""), 240)]
    }
  }
  if shop_mentions > 0 { reasons += [f"{shop_mentions} post(s) mention an antique shop or dealer"] }
  if market_mentions > 0 { reasons += [f"{market_mentions} post(s) reference the Oedo market"] }
  if japanese_names > 0 { reasons += ["display name uses a Japanese trade name"] }
  if post_count >= 2 { reasons += [f"{post_count} posts in the research set"] }
  if !booths.is_empty() {
    reasons += ["lists a stall number: " + take(unique(booths), 3).join(", ")]
  }
  VendorEvidence(post_count: post_count, total_likes: total_likes, reasons: reasons, booths: unique(booths), hashtags: take(unique(hashtags), 12), sample_captions: sample_captions)
}

## Score one vendor from evidence and optional profile details.
export pure score_evidence(evidence: VendorEvidence, details: store.ProfileDetails?) -> Float {
  var score = 0.0
  let counted = if evidence.post_count > 20 { 20 } else { evidence.post_count }
  score += counted.float() * 4.0
  let likes_part = evidence.total_likes / 500.0
  score += if likes_part < 20.0 { likes_part } else { 20.0 }
  for reason in evidence.reasons {
    if reason.find("antique shop") != null or reason.find("Japanese trade name") != null {
      score += 12.0
    } else if reason.find("Oedo market") != null {
      score += 6.0
    } else if reason.find("stall number") != null {
      score += 8.0
    } else {
      score += 3.0
    }
  }
  if details != null {
    let found = details?
    let text = (found.biography ?? "") + "\n" + (found.category ?? "") + "\n" + (found.full_name ?? "")
    if SHOP_TERMS.matches(text) or SHOP_TERMS_JA.matches(text) { score += 14.0 }
    let external_url = found.external_url ?? ""
    if external_url != "" { score += 10.0 }
    if found.is_business { score += 6.0 }
    if found.is_verified { score += 4.0 }
    let followers_part = found.follower_count / 1000.0
    score += if followers_part < 10.0 { followers_part } else { 10.0 }
    if found.address != null or found.city != null { score += 4.0 }
  }
  store.round_tenth(score)
}

proc vendor_before(left: store.Vendor, right: store.Vendor) -> Bool {
  if left.score > right.score { return true }
  if left.score < right.score { return false }
  left.post_count > right.post_count
}

proc merge_vendors(left: List[store.Vendor], right: List[store.Vendor]) -> List[store.Vendor] {
  var out: List[store.Vendor] = []
  var i = 0
  var j = 0
  while i < left.len() and j < right.len() {
    if vendor_before(right[j], left[i]) {
      out += [right[j]]
      j += 1
    } else {
      out += [left[i]]
      i += 1
    }
  }
  while i < left.len() {
    out += [left[i]]
    i += 1
  }
  while j < right.len() {
    out += [right[j]]
    j += 1
  }
  out
}

proc sort_vendors(items: List[store.Vendor]) -> List[store.Vendor] {
  if items.len() <= 1 { return items }
  let middle = items.len() / 2
  merge_vendors(sort_vendors(items[..middle]), sort_vendors(items[middle..]))
}

proc first_vendors(items: List[store.Vendor], limit: Int) -> List[store.Vendor] {
  if limit <= 0 { return [] }
  if items.len() <= limit { return items }
  items[..limit]
}

## Rank accounts from the research posts and keep the top limit.
export proc rank_vendors(posts: List[store.Post], limit: Int) -> List[store.Vendor] {
  var order: List[Str] = []
  var authors: Map[store.Post] = {}
  for post in posts {
    if post.author.username not in authors {
      order += [post.author.username]
      authors[post.author.username] = post
    }
  }
  var vendors: List[store.Vendor] = []
  for username in order {
    let evidence = collect_evidence(posts, username)
    if evidence.reasons.is_empty() { continue }
    guard let first = authors.get(username) else { continue }
    vendors += [store.Vendor(username: username, id: first.author.id, full_name: first.author.full_name, score: score_evidence(evidence, null), reasons: evidence.reasons, post_count: evidence.post_count, total_likes: evidence.total_likes, sample_captions: evidence.sample_captions, booths: evidence.booths, hashtags: evidence.hashtags, details: null)]
  }
  first_vendors(sort_vendors(vendors), limit)
}

## Raise a vendor record with decoded profile details and reasons.
export proc with_details(vendor: store.Vendor, details: store.ProfileDetails, posts: List[store.Post]) -> store.Vendor {
  let evidence = collect_evidence(posts, vendor.username)
  var reasons: List[Str] = []
  for reason in vendor.reasons { reasons += [reason] }
  let text = (details.biography ?? "") + "\n" + (details.category ?? "")
  if SHOP_TERMS.matches(text) or SHOP_TERMS_JA.matches(text) {
    reasons += ["profile bio describes an antique business"]
  }
  let external_url = details.external_url ?? ""
  if external_url != "" {
    reasons += ["publishes a website: " + external_url]
  }
  if details.is_business { reasons += ["business account"] }
  let scored = score_evidence(evidence, details)
  let score = if scored > vendor.score { scored } else { vendor.score }
  var full_name: Str? = vendor.full_name
  if details.full_name != null { full_name = details.full_name? }
  store.Vendor(username: vendor.username, id: vendor.id, full_name: full_name, score: score, reasons: unique(reasons), post_count: vendor.post_count, total_likes: vendor.total_likes, sample_captions: vendor.sample_captions, booths: vendor.booths, hashtags: vendor.hashtags, details: details)
}

proc candidate_before(left: MentionCandidate, right: MentionCandidate) -> Bool {
  left.count > right.count
}

proc merge_candidates(left: List[MentionCandidate], right: List[MentionCandidate]) -> List[MentionCandidate] {
  var out: List[MentionCandidate] = []
  var i = 0
  var j = 0
  while i < left.len() and j < right.len() {
    if candidate_before(right[j], left[i]) {
      out += [right[j]]
      j += 1
    } else {
      out += [left[i]]
      i += 1
    }
  }
  while i < left.len() {
    out += [left[i]]
    i += 1
  }
  while j < right.len() {
    out += [right[j]]
    j += 1
  }
  out
}

proc sort_candidates(items: List[MentionCandidate]) -> List[MentionCandidate] {
  if items.len() <= 1 { return items }
  let middle = items.len() / 2
  merge_candidates(sort_candidates(items[..middle]), sort_candidates(items[middle..]))
}

type MentionEntry = {count: Int, captions: List[Str]}

## Accounts mentioned repeatedly in other accounts' captions.
export proc mention_candidates(posts: List[store.Post], minimum: Int = 2) -> List[MentionCandidate] {
  var order: List[Str] = []
  var counts: Map[MentionEntry] = {}
  for post in posts {
    if post.caption == null { continue }
    let caption = post.caption ?? ""
    for username in post.mentions {
      if username == post.author.username { continue }
      if username not in counts {
        order += [username]
        counts[username] = MentionEntry(count: 0, captions: [])
      }
      guard let entry = counts.get(username) else { continue }
      var captions = entry.captions
      if captions.len() < 3 {
        captions += [store.truncate_js(whitespace_collapsed(caption), 200)]
      }
      counts[username] = MentionEntry(count: entry.count + 1, captions: captions)
    }
  }
  var candidates: List[MentionCandidate] = []
  for username in order {
    guard let entry = counts.get(username) else { continue }
    if entry.count < minimum { continue }
    candidates += [MentionCandidate(username: username, count: entry.count, captions: entry.captions)]
  }
  sort_candidates(candidates)
}

## Turn a mention candidate into an unenriched vendor record.
export pure mention_vendor(candidate: MentionCandidate) -> store.Vendor {
  let raw = candidate.count * 9
  let capped = if raw > 90 { 90 } else { raw }
  store.Vendor(username: candidate.username, id: "", full_name: null, score: capped.float(), reasons: ["mentioned in " + f"{candidate.count}" + " market caption(s)"], post_count: 0, total_likes: 0.0, sample_captions: candidate.captions, booths: [], hashtags: [], details: null)
}
