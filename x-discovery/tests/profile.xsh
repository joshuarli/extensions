use profile

test sample_filters_only_conversation_items {
  let data = json.decode(r"""{"data":{"user":{"result":{"timeline":{"timeline":{"instructions":[{
    "type":"TimelineAddEntries","entries":[
      {"entryId":"tweet-1","content":{"itemContent":{"tweet_results":{"result":{"legacy":{"user_id_str":"2"}}}}}},
      {"entryId":"profile-conversation-part","content":{"items":[
        {"entryId":"part-tweet-2","item":{"itemContent":{"tweet_results":{"result":{"legacy":{"user_id_str":"2"}}}}}},
        {"entryId":"part-tweet-3","item":{"itemContent":{"tweet_results":{"result":{"legacy":{"user_id_str":"1"}}}}}}
      ]}}
    ]
  }]}}}}}}""")?
  let page = profile.parse(data, "stamp", "1", "fallback")
  assert page["valid"] == true
  assert json.get(page, ["accounting", "posts"])? == 2
  assert json.get(page, ["posts", 0, "tweet_id"])? == "1"
  assert json.get(page, ["posts", 1, "tweet_id"])? == "3"
  assert json.get(page, ["posts", 1, "author_handle"])? == "fallback"
  assert json.get(page, ["posts", 1, "observed_at"])? == "stamp"
}
