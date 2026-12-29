##! Classify discovery posts against project topic terms.

## Topic classification outcomes.
export enum Verdict { Relevant, Unrelated, InsufficientEvidence }

## A weighted topic term.
export type Term = {name: Str, weight: Float}

## Project fields used for topic classification.
export type Project = {id: Str, threshold: Float, positive: List[Term], negative: List[Term]}

## The topic score and evidence for a post.
export type Judgment = {verdict: Verdict, score: Float, matched_terms: List[Str], penalized_terms: List[Str], reason: Str}

proc number(value: Any) -> Result[Float, Error] {
  if let Ok(n) = value.require(Int) { return n.float() }
  value.require(Float)?
}

proc terms(raw: Any) -> Result[List[Term], Error] {
  var result: List[Term] = []
  for pair in raw.require(List[Any])? {
    let term = Term(name: json.get(pair, [0])?.require(Str)?, weight: number(json.get(pair, [1])?)?)
    fail "Every topic term needs a name and a non-negative weight." if term.name.trim() == "" or term.weight < 0.0
    result += [term]
  }
  result
}

## Decode the weighted fields used by the classifier.
export proc project(raw: Any) -> Result[Project, Error] {
  let threshold = number(json.get(raw, ["relevance_threshold"])?)?
  fail "relevance_threshold must be a non-negative number." if threshold < 0.0
  Project(id: json.get(raw, ["id"])?.require(Str)?, threshold:, positive: terms(json.get(raw, ["topic_terms"])?)?, negative: terms(json.get(raw, ["negative_terms"], []))?)
}

## Classify text using weighted project terms.
export proc classify(text: Str, project: Project) -> Result[Judgment, Error] {
  let trimmed = text.trim()
  var utf16_length = 0
  for index in range(trimmed.count_chars()) {
    let char = trimmed[index..index + 1]
    utf16_length += if char.byte_len() == 4 { 2 } else { 1 }
  }
  if utf16_length < 10 {
    return Judgment(verdict: .InsufficientEvidence, score: 0.0, matched_terms: [], penalized_terms: [], reason: "Not enough text to judge; the meaning may be in an image.")
  }
  let without_urls = rx"https?://\S+".replace(trimmed, with: " ")
  let without_short = rx"\bt\.co/\S+".replace(without_urls, with: " ")
  let normalized = rx"@[A-Za-z0-9_]+".replace(without_short, with: " ").lower().nfkc()
  var matched: List[Str] = []
  var penalized: List[Str] = []
  var score = 0.0
  for term in project.positive {
    if term.name.lower() in normalized { matched += [term.name]; score += term.weight }
  }
  for term in project.negative {
    if term.name.lower() in normalized { penalized += [term.name]; score -= term.weight }
  }
  let relevant = score >= project.threshold
  let verdict: Verdict = if relevant { .Relevant } else { .Unrelated }
  let reason = if relevant { f"Matched {matched.join(", ")}." } else if penalized.len() > 0 {
    let terms = if matched.len() > 0 { matched.join(", ") } else { "none" }
    f"Matched {terms} but penalized {penalized.join(", ")}."
  } else { f"No strong signal for {project.id} in the text." }
  Judgment(verdict:, score:, matched_terms: matched, penalized_terms: penalized, reason:)
}
