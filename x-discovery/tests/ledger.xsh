use ledger

test local_status_round_trip { |ctx|
  let file = test.temp_dir(ctx)? / "finds.jsonl"
  assert ledger.followed(file)? == []
  assert ledger.set_status(file, "a", null)? == 0
  assert !file.exists()?
  file.write(r"""{"tweet_id":"1","author_id":"a","author_handle":"a","source_url":"","topic_score":1.5,"links":[],"note":"映画","discovered_at":"","status":"seen"}""")?
  assert ledger.set_status(file, "a", "first")? == 1
  assert ledger.followed(file)? == ["a"]
  assert ledger.set_status(file, "a", "later")? == 0
  assert "first" in file.read_text()?
  assert ledger.set_status(file, "a", null)? == 1
  assert "followed_at" not in file.read_text()?
  assert ledger.followed(file)? == []
}
