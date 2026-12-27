use profile
use assets

pure page(instructions: Str) -> Any {
  json.decode("""{"data":{"user":{"result":{"timeline":{"timeline":{"instructions":""" + instructions + "}}}}}}")?
}

test pins_and_context {
  let body = page("""[
    {"type":"TimelinePinEntry","entry":{"content":{"entryType":"TimelineTimelineItem","itemContent":{"itemType":"TimelineTweet","tweet_results":{"result":{"rest_id":"11","legacy":{"user_id_str":"14961859"}}}}}}},
    {"type":"TimelineAddEntries","entries":[
      {"content":{"entryType":"TimelineTimelineModule","items":[
        {"item":{"itemContent":{"itemType":"TimelineTweet","tweet_results":{"result":{"rest_id":"10","legacy":{"user_id_str":"9"}}}}}},
        {"item":{"itemContent":{"itemType":"TimelineTweet","tweet_results":{"result":{"tweet":{"rest_id":"12","legacy":{"user_id_str":"14961859"}}}}}}}
      ]}},
      {"content":{"entryType":"TimelineTimelineCursor","cursorType":"Bottom","value":"next"}}
    ]}
  ]""")
  let rows = profile.entries(body)?
  assert json.get(profile.posts(rows[0])?, [0,"rest_id"])? == "11"
  assert profile.tweets(rows[1])?.len() == 2
  let owned = profile.posts(rows[1])?
  assert owned.len() == 1 and json.get(owned, [0,"rest_id"])? == "12"
  let initial = profile.Head(page: 0, cursor: "", ended: false)
  let next = profile.advance(initial, body)?
  assert next.page == 1 and next.cursor == "next" and !next.ended
  assert profile.advance(next, body) is Err(_)
}

test only_explicit_bottom_ends_a_feed {
  let head = profile.Head(page: 4, cursor: "previous", ended: false)
  assert profile.advance(head, page("[]")) is Err(_)
  assert profile.advance(head, page("""[{"type":"TimelineTerminateTimeline","direction":"Top"}]""")) is Err(_)
  assert profile.advance(head, page("""[{"type":"NewInstruction"}]""")) is Err(_)
  assert profile.advance(head, json.decode("""{"errors":[{"message":"rate limit"}]}""")?) is Err(_)
  let end = profile.advance(head, page("""[{"type":"TimelineTerminateTimeline","direction":"Bottom"}]"""))?
  assert end.ended and end.page == 5
}

test repost_uses_best_mp4_and_keeps_poster {
  let post = json.decode("""{"rest_id":"13","legacy":{"created_at":"date","retweeted_status_result":{"result":{"legacy":{"extended_entities":{"media":[
    {"type":"video","media_url_https":"https://pbs.twimg.com/poster.jpg","video_info":{"variants":[
      {"content_type":"video/mp4","bitrate":42,"url":"https://video.twimg.com/high.mp4"},
      {"content_type":"video/mp4","bitrate":5,"url":"https://video.twimg.com/low.mp4"}
    ]}}
  ]}}}}}}""")?
  let files = assets.decode(post)?.files
  assert files.len() == 2
  assert files[0].suffix == .Jpeg and files[1].url == "https://video.twimg.com/high.mp4"
  assert !assets.valid(b"<html>", .Jpeg)
  assert assets.valid(b"0000ftyp", .Mp4)
}

test untrusted_media_is_rejected {
  let post = json.decode("""{"legacy":{"entities":{"media":[{"type":"photo","media_url_https":"https://pbs.twimg.com.example.org/a.jpg"}]}}}""")?
  assert assets.decode(post) is Err(_)
}

test default_media_limit_matches_the_archive_cli {
  assert !assets.oversized(16777216)
  assert assets.oversized(16777217)
}

test parent_lookup_excludes_other_conversation_entries {
  let body = json.decode("""{"data":{"threaded_conversation_with_injections_v2":{"instructions":[{"entries":[
    {"entryId":"tweet-10","content":{"entryType":"TimelineTimelineItem","itemContent":{"itemType":"TimelineTweet","tweet_results":{"result":{"rest_id":"10","legacy":{"user_id_str":"14961859"}}}}}},
    {"entryId":"tweet-11","content":{"entryType":"TimelineTimelineItem","itemContent":{"itemType":"TimelineTweet","tweet_results":{"result":{"rest_id":"11","legacy":{"user_id_str":"999"}}}}}},
    {"entryId":"tweet-12","content":{"itemContent":{"itemType":"TimelineTweet","tweet_results":{}}}}
  ]}]}}}""")?
  let raw = profile.focal(body, "10")? ?? ""
  assert json.get(json.decode(raw)?, ["rest_id"])? == "10"
  assert profile.focal(body, "11") is Err(_)
  assert profile.focal(body, "12")? == null
  assert profile.focal(body, "13") is Err(_)
}

test search_checks_identity_query_and_termination {
  let url = "https://x.com/i/api/graphql/fixture/SearchTimeline?variables=%7B%22rawQuery%22%3A%22q%22%2C%22product%22%3A%22Latest%22%7D"
  let body = json.decode("""{"data":{"search_by_raw_query":{"search_timeline":{"timeline":{"instructions":[
    {"type":"TimelineAddEntries","entries":[
      {"content":{"entryType":"TimelineTimelineItem","itemContent":{"itemType":"TimelineTweet","tweet_results":{"result":{"rest_id":"11","legacy":{"user_id_str":"14961859"}}}}}},
      {"content":{"entryType":"TimelineTimelineItem","itemContent":{"itemType":"TimelineTweet","tweet_results":{"result":{"rest_id":"12","legacy":{"user_id_str":"1"}}}}}}
    ]}
  ]}}}}}""")?
  let sample = profile.sample(url, "q", body)?
  assert !sample.ended and sample.matches.len() == 1 and "11" in sample.matches
  assert profile.sample(url, "another", body) is Err(_)
  assert profile.sample(url.replace("Latest", with: "Top"), "q", body) is Err(_)
  assert profile.sample(url.replace("x.com", with: "x.com.invalid"), "q", body) is Err(_)
  assert profile.sample(url, "q", json.decode("""{"errors":[{}]}""")?) is Err(_)
  let empty = json.decode("""{"data":{"search_by_raw_query":{"search_timeline":{"timeline":{"instructions":[]}}}}}""")?
  assert profile.sample(url, "q", empty) is Err(_)
}
