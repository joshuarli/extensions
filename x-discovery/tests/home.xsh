use home

test offline_home_fixture { |ctx|
  let root = path.absolute(ctx.file)?.parent().parent().parent()
  let data = json.read(root / "x-discovery-core/test/fixtures/home-timeline.json")?
  let parsed = home.parse(data, "stamp")
  assert parsed["valid"] == true
  assert parsed["nextCursor"] == "cursor-bottom"
  assert json.get(parsed, ["accounting", "total"])? == 5
  assert json.get(parsed, ["accounting", "nonPost"])? == 1
  assert json.get(parsed, ["accounting", "unavailable"])? == 1
  assert json.get(parsed, ["posts", 0, "tweet_id"])? == "100"
  assert json.get(parsed, ["posts", 0, "observed_at"])? == "stamp"
  assert json.get(parsed, ["posts", 0, "favorite_count"])? == 42
  assert json.get(parsed, ["posts", 0, "urls", 0, "url"])? == "https://drive.google.com/file/d/xyz/view"
}

test unknown_post_preserves_counts_but_never_advances {
  let data = json.decode(r"""{"data":{"home":{"home_timeline_urt":{"instructions":[{"type":"TimelineAddEntries","entries":[
    {"content":{"entryType":"TimelineTimelineCursor","cursorType":"Bottom","value":"next"}},
    {"content":{"entryType":"TimelineTimelineItem","itemContent":{"tweet_results":{"result":42}}}}
  ]}]}}}}""")?
  let parsed = home.parse(data, "stamp")
  assert parsed["valid"] == false
  assert "nextCursor" not in parsed
  assert json.get(parsed, ["accounting", "cursors"])? == 1
  assert json.get(parsed, ["accounting", "postBearingUnsupported"])? == 1
}
