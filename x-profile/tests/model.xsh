use command
use history
use model

const AT = "2026-01-02T03:04:05.000Z"

proc fixture(ctx: TestContext, name: Str) -> Result[Any, Error] {
  json.read(path.absolute(ctx.file)?.parent().parent().parent() / "x-archive-core/test/fixtures" / f"{name}.json")?
}

pure post(id: Str, fields: Map[Any]) -> model.Saved { model.Saved(id:, post: {tweet_id: id, status: "available", ...fields}, raw: null) }

# x-archive-core/test/profile-feeds.test.ts decodes the same pages and expects the same records.
test feeds_decode_as_in_the_extension { |ctx|
  let expected = fixture(ctx, "profile-feeds.expected")?.require(Map[Any])?
  assert expected.keys().len() == 4
  for {key, value} in expected {
    let page = model.page(model.instructions(fixture(ctx, f"profile-feeds/{key}")?), "100", AT)?
    let found: Map[Any] = {terminated: page.ended, next: page.next, posts: [row.post for row in page.own]}
    assert json.encode(found)? == json.encode(value)?, key
  }
}

pure entries(text: Str) -> Any { json.decode(f"[{{\"type\":\"TimelineAddEntries\",\"entries\":[{text}]}}]") ?? null }

test shapes_that_could_hide_posts_are_refused {
  for text in [
    "{}", "{\"entryId\":\"tweet-1\"}", "{\"entryId\":\"cursor-bottom-0\",\"content\":{}}",
    "{\"entryId\":\"profile-conversation-1\",\"content\":{\"items\":[{\"entryId\":\"profile-conversation-1-tweet-5\",\"item\":{\"itemContent\":{\"tweet_results\":{\"result\":{\"rest_id\":\"5\"}}}}}]}}",
  ] { assert model.page(entries(text), "100", AT) is Err(_), text }
  assert model.page(null, "100", AT) is Err(_)
  assert model.page([{type: "TimelineSurprise"}], "100", AT) is Err(_)
  assert !model.page([{type: "TimelineTerminateTimeline", direction: "Top"}], "100", AT)?.ended
}

test a_later_loss_never_replaces_saved_content {
  let old = post("7", {full_text: "kept", media: [{type: "photo"}], metrics: {likes: 4, views: 9}, first_seen_at: "a", observed_at: "a"})
  let gone = model.Saved(id: "7", post: {tweet_id: "7", status: "unavailable", unavailable_reason: "gone", first_seen_at: "b", observed_at: "b"}, raw: null)
  let after = model.merge(old, gone).post
  assert after["full_text"] == "kept" and after["status"] == "available" and "unavailable_reason" not in after
  assert after["first_seen_at"] == "a" and after["observed_at"] == "b"
  let thinner = model.merge(old, post("7", {full_text: "edited", media: [], metrics: {likes: 5, views: null}, first_seen_at: "b", observed_at: "b"})).post
  assert thinner["full_text"] == "edited"
  assert json.get(thinner, ["media", 0, "type"])? == "photo"
  assert json.get(thinner, ["metrics", "likes"])? == 5 and json.get(thinner, ["metrics", "views"])? == 9
}

test handles_and_profile_addresses {
  for text in ["ada", "@ada", "https://x.com/ada", "https://x.com/ada/with_replies?x=1", "ada/media"] { assert command.handle(text) == "ada", text }
  for text in ["", "@", "home", "https://x.com/i/bookmarks", "https://x.com.evil.example/ada", "https://twitter.example/ada", "ada/status/1", "a-b", "sixteencharacters"] {
    assert command.handle(text) == null, text
  }
}

test sizes {
  assert command.size("0")? == 0 and command.size("12")? == 12 and command.size("3k")? == 3072 and command.size("2MB")? == 2097152 and command.size("1g")? == 1073741824
  for text in ["", "-1", "1.5M", "MB", "99999999999999G"] { assert command.size(text) is Err(_), text }
}

test raw_pack_roundtrips {
  let raw = "{\"data\":{\"user\":{\"result\":{\"__typename\":\"User\",\"rest_id\":\"100\"}}}}"
  let packed = model.pack_raw(raw)?
  assert packed != null and packed.starts_with("gz:")
  assert model.unpack_raw(packed)? == raw
  assert model.unpack_raw(raw)? == raw
  assert model.pack_raw(null)? == null
  assert model.unpack_raw(null)? == null
}

test months {
  let one = history.span("2021-11") ?? history.Span(from: 0, to: 0)
  assert one.from == one.to and one.from == 2021 * 12 + 10
  assert history.span("2021-11..2022-01") == history.Span(from: 2021 * 12 + 10, to: 2022 * 12)
  assert history.span("all") != null
  for text in ["", "2021", "2021-00", "2021-13", "2022-01..2021-12", "2021-01..2021-02..2021-03"] { assert history.span(text) == null, text }
}
