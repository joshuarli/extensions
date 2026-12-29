use backend
use browser
use collect
use follow
use interruption
use observe
use store

proc scenario(dir: Path, file: Path) -> Result[Unit, Error] {
  let home = file.parent().parent()
  let root = home.parent()
  let runner = root / "xsh/run"
  let driver = dir / "driver"
  driver.write(f"#!/bin/sh\nexec '{runner}' '{home}/fixtures/browser-driver.xsh' \"$@\"\n", mode: 0o755)
  (dir / "viewer").write("42")
  (dir / "handle").write("")
  Ok(())
}

proc capture_file(queue: Path, name: Str, variables: Str, cursor: Str, request_body: Str? = null) {
  let body = "{\"data\":{\"home\":{\"home_timeline_urt\":{\"instructions\":[{\"type\":\"TimelinePinEntry\"},{\"type\":\"TimelineAddEntries\",\"entries\":[{\"content\":{\"entryType\":\"TimelineTimelineCursor\",\"cursorType\":\"Bottom\",\"value\":\"" + cursor + "\"}}]}]}}}}"
  let encoded = variables.replace("%", with: "%25").replace("{", with: "%7B").replace("}", with: "%7D").replace("\"", with: "%22").replace(",", with: "%2C").replace(":", with: "%3A")
  let url = "https://x.com/i/api/graphql/qid/HomeTimeline" + (if request_body == null { "?variables=" + encoded } else { "" })
  let row = json.encode({url: url, status: 200, body: body, headers: {authorization: "Bearer x"}, request_body: request_body})?
  (queue / name).write(row)
}

proc open_tab(dir: Path) -> Result[browser.Tab, Error] {
  let signals = interruption.open()?
  browser.open(dir / "driver", dir.display(), "home", [], signals, "hint")
}

proc canned(dir: Path, operation: Str, name: Str, body: Str) {
  let queue = dir / "queue" / operation
  queue.mkdir(parents: true)?
  let text = json.encode({url: f"https://x.com/i/api/graphql/qid/{operation}?variables=%7B%7D", status: 200, body: body, headers: {}})?
  (queue / name).write(text)
}

test collect_two_home_pages { |ctx|
  let dir = test.temp_dir(ctx)?
  scenario(dir, path.absolute(ctx.file)?)?
  let home = path.absolute(ctx.file)?.parent().parent()
  let root = home.parent()
  (dir / "responses/HomeTimeline").mkdir(parents: true)?
  (dir / "responses/HomeTimeline/main.json").write((home / "fixtures/home-timeline.json").read_text()?)
  (dir / "responses/HomeTimeline/cursor-bottom.json").write((home / "fixtures/home-page2.json").read_text()?)
  (dir / "responses/HomeTimeline/first.json").write((home / "fixtures/home-timeline.json").read_text()?)
  canned(dir, "HomeTimeline", "1.json", "{}")
  let tab = open_tab(dir)?
  defer browser.close(tab)
  let out = dir / "store-out"
  let signals = interruption.open()?
  let summary = collect.collect_feed(tab, root, out, "home-for-you", 5, signals)?
  assert summary.pages == 2
  assert summary.stopReason == "timeline_complete"
  assert summary.posts > 0
  assert summary.newPosts == summary.posts
  let ids = store.post_ids(root, out)?
  assert ids.len() == summary.posts
}

test collect_home_budget_stops_at_max_pages { |ctx|
  let dir = test.temp_dir(ctx)?
  scenario(dir, path.absolute(ctx.file)?)?
  let home = path.absolute(ctx.file)?.parent().parent()
  let root = home.parent()
  (dir / "responses/HomeTimeline").mkdir(parents: true)?
  (dir / "responses/HomeTimeline/main.json").write((home / "fixtures/home-timeline.json").read_text()?)
  (dir / "responses/HomeTimeline/first.json").write((home / "fixtures/home-timeline.json").read_text()?)
  canned(dir, "HomeTimeline", "1.json", "{}")
  let tab = open_tab(dir)?
  defer browser.close(tab)
  let out = dir / "store-out2"
  let signals = interruption.open()?
  let summary = collect.collect_feed(tab, root, out, "home-for-you", 1, signals)?
  assert summary.pages == 1
  assert summary.stopReason == "max_pages"
}

test enrich_samples_one_profile { |ctx|
  let dir = test.temp_dir(ctx)?
  scenario(dir, path.absolute(ctx.file)?)?
  let home = path.absolute(ctx.file)?.parent().parent()
  let root = home.parent()
  (dir / "responses/UserByScreenName").mkdir(parents: true)?
  (dir / "responses/UserByScreenName/bob.json").write("{\"data\":{\"user\":{\"result\":{\"rest_id\":\"777\"}}}}")
  (dir / "responses/UserTweets").mkdir(parents: true)?
  (dir / "responses/UserTweets/first.json").write(r"""{"data":{"user":{"result":{"timeline":{"timeline":{"instructions":[{"type":"TimelineAddEntries","entries":[{"entryId":"tweet-1","content":{"itemContent":{"tweet_results":{"result":{"legacy":{"user_id_str":"777"}}}}}},{"entryId":"profile-conversation-part","content":{"items":[{"entryId":"part-tweet-2","item":{"itemContent":{"tweet_results":{"result":{"legacy":{"user_id_str":"777"}}}}}}]}}]}]}}}}}}""")
  canned(dir, "UserByScreenName", "1.json", "{}")
  canned(dir, "UserTweets", "1.json", "{}")
  let tab = open_tab(dir)?
  defer browser.close(tab)
  let out = dir / "store-out3"
  let signals = interruption.open()?
  let result = collect.enrich(tab, root, out, ["bob"], 2, signals)?
  assert result.handles == 1, result.failures.join(";")
  assert result.posts == 2
  assert result.failures.is_empty()
}

test follow_dry_run_skips_unfollowed { |ctx|
  let dir = test.temp_dir(ctx)?
  scenario(dir, path.absolute(ctx.file)?)?
  let ledger_path = dir / "finds.jsonl"
  ledger_path.write(r"""{"tweet_id":"1","author_id":"888","author_handle":"carol","source_url":"","topic_score":1.5,"links":[],"note":"","discovered_at":"","status":"followed","followed_at":"2026-01-01T00:00:00Z"}""" + "\n")
  (dir / "responses/UserByScreenName").mkdir(parents: true)?
  (dir / "responses/UserByScreenName/bob.json").write("{\"data\":{\"user\":{\"result\":{\"rest_id\":\"777\",\"relationship_perspectives\":{\"following\":false}}}}}")
  (dir / "responses/UserByScreenName/carol.json").write("{\"data\":{\"user\":{\"result\":{\"rest_id\":\"888\",\"relationship_perspectives\":{\"following\":true}}}}}")
  canned(dir, "UserByScreenName", "1.json", "{}")
  let tab = open_tab(dir)?
  defer browser.close(tab)
  let signals = interruption.open()?
  let result = follow.follow_handles(tab, ledger_path, dir, ["bob", "carol"], true, signals)?
  assert result.skipped == ["bob"]
  assert result.alreadyFollowing == ["carol"]
  assert result.followed.is_empty()
  assert result.failures.is_empty()
}

test follow_records_followed_author { |ctx|
  let dir = test.temp_dir(ctx)?
  scenario(dir, path.absolute(ctx.file)?)?
  let ledger_path = dir / "finds.jsonl"
  ledger_path.write(r"""{"tweet_id":"1","author_id":"777","author_handle":"bob","source_url":"","topic_score":1.5,"links":[],"note":"","discovered_at":"","status":"seen"}""" + "\n")
  (dir / "responses/UserByScreenName").mkdir(parents: true)?
  (dir / "responses/UserByScreenName/bob.json").write("{\"data\":{\"user\":{\"result\":{\"rest_id\":\"777\",\"relationship_perspectives\":{\"following\":false}}}}}")
  (dir / "follow.json").write("{\"data\":{\"user\":{\"following\":true}}}")
  canned(dir, "UserByScreenName", "1.json", "{}")
  let tab = open_tab(dir)?
  defer browser.close(tab)
  let signals = interruption.open()?
  let result = follow.follow_handles(tab, ledger_path, dir, ["bob"], false, signals)?
  assert result.followed == ["bob"]
  assert result.failures.is_empty()
  assert "\"status\":\"followed\"" in ledger_path.read_text()?, ledger_path.read_text()?
}

test observe_home_derives_recipe { |ctx|
  let dir = test.temp_dir(ctx)?
  scenario(dir, path.absolute(ctx.file)?)?
  let queue = dir / "queue/HomeTimeline"
  queue.mkdir(parents: true)?
  capture_file(queue, "1-initial.json", "{\"count\":20}", "CURSOR1")
  capture_file(queue, "2-cont.json", "{\"count\":20,\"cursor\":\"CURSOR1\"}", "CURSOR2")
  capture_file(queue, "3-fresh.json", "{\"count\":20}", "CURSOR3")
  let tab = open_tab(dir)?
  defer browser.close(tab)
  let out = dir / "out"
  let signals = interruption.open()?
  let result = observe.observe(tab, "HomeTimeline", "42", out, signals)?
  assert result.observations == 3
  let recipe = (out / "recipes/HomeTimeline.json").read_text()?
  assert "\"operation\": \"HomeTimeline\"" in recipe, recipe
  assert "\"cursor\"" in recipe
  let saved = (out / "observations/HomeTimeline.json").read_text()?
  assert "\"continuation\"" in saved, saved
}

test observe_post_variables_derives_recipe { |ctx|
  let dir = test.temp_dir(ctx)?
  scenario(dir, path.absolute(ctx.file)?)?
  let queue = dir / "queue/HomeTimeline"
  queue.mkdir(parents: true)?
  post_capture(queue, "1-initial.json", "{\"count\":20}", "CURSOR1")
  post_capture(queue, "2-cont.json", "{\"count\":20,\"cursor\":\"CURSOR1\"}", "CURSOR2")
  post_capture(queue, "3-fresh.json", "{\"count\":20}", "CURSOR3")
  let tab = open_tab(dir)?
  defer browser.close(tab)
  let out = dir / "post-out"
  let signals = interruption.open()?
  let result = observe.observe(tab, "HomeTimeline", "42", out, signals)?
  assert result.observations == 3
  let recipe = json.read(out / "recipes/HomeTimeline.json")?.require(observe.Recipe)?
  assert recipe.method == observe.Post
  assert "cursor" in recipe.response_dependencies
  let saved = json.read(out / "observations/HomeTimeline.json")?.require(List[observe.Observation])?
  assert saved[0].method == observe.Post
  assert saved[0].values["count"] == 20
  assert saved[0].values["queryId"] == "qid"
  assert saved[0].values["variables"] == json.decode("{\"count\":20}")?
}

proc post_capture(queue: Path, name: Str, variables: Str, cursor: Str) {
  let request_body = json.encode({queryId: "qid", variables: json.decode(variables)?})?
  capture_file(queue, name, variables, cursor, request_body)
}
