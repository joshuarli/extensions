use media

test retains_positions_and_first_best_mp4 {
  let variants = [
    {content_type: "video/mp4", bitrate: 1.5, url: "low"},
    {content_type: "video/mp4", bitrate: 2.5, url: "first"},
    {content_type: "video/mp4", bitrate: 2.5, url: "second"},
    {content_type: "other", bitrate: 9.0, url: "other"},
  ]
  let items: List[Any] = [null, {type: "animated_gif", variants}, {type: "video", variants: []}]
  let quote = {media: [{type: "photo", url: "https://example.org/a.PNG?size=orig"}]}
  let result = media.plan({tweet_id: "../123", status: "available", media: items, quoted_tweet: quote})
  assert result.missing == 2
  assert result.jobs.len() == 2
  assert result.jobs[0].filename == "123_1.mp4"
  assert result.jobs[0].url == "first"
  assert result.jobs[1].filename == "123_quoted_0.png"
}

test counts_malformed_sources_and_ignores_unavailable_posts {
  let quote = {status: "unavailable", media: [null]}
  let result = media.plan({tweet_id: "42", status: "available", media: null, quoted_tweet: quote})
  assert result.jobs.is_empty() and result.missing == 1
  assert media.plan({status: "available", tweet_id: ""}).missing == 1
  assert media.plan({status: "unavailable", media: [null]}).missing == 0
}
