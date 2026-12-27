while true {
  let line = io.stdin_line()?
  break when line == ""
  let expression = json.decode(line)?.require(Str)?
  let id = if "\"focalTweetId\":\"99\"" in expression { "99" } else if "\"focalTweetId\":\"98\"" in expression { "98" } else { "97" }
  let parent = (id as Int) - 1
  let post = {rest_id: id, legacy: {user_id_str: "14961859", in_reply_to_user_id_str: "14961859", in_reply_to_status_id_str: f"{parent}"}}
  let item = {itemType: "TimelineTweet", tweet_results: {result: post}}
  let entry = {entryId: f"tweet-{id}", content: {entryType: "TimelineTimelineItem", itemContent: item}}
  let body = json.encode({data: {threaded_conversation_with_injections_v2: {instructions: [{entries: [entry]}]}}})?
  let remaining = if id == "98" { "3" } else { "5" }
  let status = if id == "97" { 429 } else { 200 }
  print --flush (json.encode({body, remaining, status, reset: null})?)
}
