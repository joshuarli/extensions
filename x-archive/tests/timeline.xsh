use timeline

test reject_partial_bookmark_pages {
  let cursor = {entryId: "cursor-bottom-1", content: {value: "next"}}
  let item = {entryId: "tweet-42", content: {itemContent: {tweet_results: {result: {rest_id: "42"}}}}}
  let entries: List[Any] = [cursor, item, null]
  let instructions = [{type: "TimelineAddEntries", entries}]
  let page = timeline.bookmarks({data: {bookmark_collection_timeline: {timeline: {instructions}}}}, "now")
  assert page["valid"] == false
  assert page["detail"] == "stream contained a non-object entry"
  assert page["nextCursor"] == null
  assert page["bookmarks"] == []
}

test keep_raw_likes_and_termination {
  let result = {rest_id: "42", extra: "keep", legacy: {full_text: "saved"}}
  let entry = {entryId: "tweet-42", content: {itemContent: {tweet_results: {result}}}}
  let instructions: List[Any] = [{type: "TimelinePinEntry", entry}, {type: "TimelineTerminateTimeline"}]
  let page = timeline.user_page({data: {user: {result: {timeline_v2: {timeline: {instructions}}}}}}, "now")
  assert page["valid"] == true
  assert page["terminated"] == true
  assert json.get(page, ["bookmarks", 0, "full_text"])? == "saved"
  assert json.get(page, ["bookmarks", 0, "raw_tweet", "extra"])? == "keep"
}
