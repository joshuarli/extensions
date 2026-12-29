##! Project a user timeline into the discovery ledger's profile observations.

use model
use timeline

pure sample(post: Any, at: Str, author: Str, handle: Str) -> Map[Any] {
  let urls: List[Any] = collect {
    for link in model.items(post, ["entities", "urls"]) {
      let url = model.text(link, ["expanded_url"]) ?? ""
      if url != "" { yield {url, display_url: model.text(link, ["display_url"]) ?? url} }
    }
  }
  {
    tweet_id: model.text(post, ["tweet_id"]),
    author_id: model.text(post, ["author", "user_id"]) ?? author,
    author_handle: model.text(post, ["author", "screen_name"]) ?? handle,
    author_name: model.text(post, ["author", "name"]),
    created_at: model.text(post, ["created_at"]) ?? "",
    full_text: model.text(post, ["full_text"]) ?? "",
    lang: model.text(post, ["lang"]) ?? "",
    urls, favorite_count: 0, retweet_count: 0,
    relationship: {kind: "original", source_tweet_id: null, source_handle: null},
    observed_at: at,
  }
}

## Account for the sampled posts, including conversation items, as one profile page.
export pure parse(data: Any, at: Str, author: Str, handle: Str) -> Map[Any] {
  let page = timeline.user_page(data, at, author)
  let posts = [sample(post, at, author, handle) for post in model.items(page, ["bookmarks"])]
  let nextCursor = model.text(page, ["nextCursor"])
  let accounting = {
    total: posts.len(), posts: posts.len(), cursors: if nextCursor == null { 0 } else { 1 },
    nonPost: 0, unavailable: 0, unsupported: 0, postBearingUnsupported: 0, modulePosts: 0,
  }
  if page["valid"] == false { return {valid: false, detail: page["detail"], accounting} }
  {valid: true, posts, nextCursor, accounting}
}
