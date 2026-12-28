use topic

test shared_movie_evaluation { |ctx|
  let root = path.absolute(ctx.file)?.parent().parent().parent()
  let project = topic.project(json.read(root / "x-discovery-core/projects/movies.json")?)?
  let cases = json.read(root / "x-discovery-core/test/fixtures/movies-eval.json")?.require(List[Any])?
  for entry in cases {
    let text = json.get(entry, ["text"])?.require(Str)?
    let expected = json.get(entry, ["expected"])?.require(Str)?
    let verdict = topic.classify(text, project)?.verdict
    let actual = match verdict { topic.Relevant => "relevant", topic.Unrelated => "unrelated", topic.InsufficientEvidence => "insufficient_evidence" }
    assert actual == expected, text
  }
}

test score_evidence_and_utf16_length { |ctx|
  let root = path.absolute(ctx.file)?.parent().parent().parent()
  let project = topic.project(json.read(root / "x-discovery-core/projects/movies.json")?)?
  let relevant = topic.classify("Criterion and MUBI picks tonight", project)?
  assert relevant.score == 4.0
  assert relevant.matched_terms == ["mubi", "criterion"]
  assert relevant.reason == "Matched mubi, criterion."
  let penalized = topic.classify("That is the criterion for accepting this patch", project)?
  assert penalized.score == -2.0
  assert penalized.penalized_terms == ["criterion for"]
  assert penalized.reason == "Matched criterion but penalized criterion for."
  let unrelated: topic.Verdict = .Unrelated
  let insufficient: topic.Verdict = .InsufficientEvidence
  assert topic.classify("📼📼📼📼📼", project)?.verdict == unrelated
  assert topic.classify("📼📼📼📼", project)?.verdict == insufficient
  let fractional = topic.project(json.decode("""{"id":"test","relevance_threshold":0.5,"topic_terms":[["film",0.5]]}""")?)?
  assert topic.classify("ＦＩＬＭ discussion", fractional)?.score == 0.5
  assert topic.classify("https://example.com/film @film nothing here", fractional)?.score == 0.0
  assert topic.project(json.decode("""{"id":"test","relevance_threshold":1,"topic_terms":[["film",-1]]}""")?) is Err(_)
}
