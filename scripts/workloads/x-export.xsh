##! Round-trip the recorded logged-out conversation through a 500-post export.

const ROOT = "9000000000000000010"
const AT = "2026-11-17T00:00:00.000Z"
type RefPost = {tweet_id: Str}
type Ref = {rest_id: Str}
type Restored = {records: List[RefPost]}
type User = {screen_name: Str, name: Str}
type Verification = {is_blue_verified: Bool}
type Relationships = {followers: Int}
type Author = {rest_id: Str, core: User, verification: Verification, relationship_counts: Relationships}
type UserResult = {result: Author}
type Core = {user_results: UserResult}
type Details = {created_at_ms: Int, full_text: Str}
type Legacy = {lang: Str}
type Counts = {favorite_count: Int, retweet_count: Int, reply_count: Int, bookmark_count: Int}
type Mention = {screen_name: Str}
type Tweet = {rest_id: Str, core: Core, details: Details, legacy: Legacy, counts: Counts, reply_to_results: Ref?, reply_to_user_results: Ref?, mention_entities: List[Mention]}
type ResultBody = {result: Map[Any]}
type Content = {tweet_results: ResultBody}
type Item = {content: Content}
type Child = {item: Item}
type TimelineEntry = {content: Content?, items: List[Child]?}
type Entry = {content: TimelineEntry}
type Step = {entries: List[Entry]?}
type Timeline = {instructions: List[Step]}
type Data = {threaded_conversation_with_injections_v2: Timeline}
type Payload = {data: Data}

proc records() -> Result[List[Map[Any]], Error] {
  let html = p"x-archive-core/test/fixtures/conversation-page.html".read_text()?
  let parts = html.split("kind:\"Result.Ok\",value:", maxsplit: 1)
  guard parts.len() == 2 else { fail "No recorded conversation" }
  let body = json.decode(parts[1].split("};</script>", maxsplit: 1)[0])?.require(Str)?
  let payload = json.decode(body)?.require(Payload)?
  var parsed: List[Map[Any]] = []
  for step in payload.data.threaded_conversation_with_injections_v2.instructions {
    var contents: List[Content] = []
    for entry in step.entries ?? [] {
      if entry.content.content != null { contents += [entry.content.content] }
      for child in entry.content.items ?? [] { contents += [child.item.content] }
    }
    for content in contents {
      let raw = content.tweet_results.result
      let tweet = raw.require(Tweet)?
      let user = tweet.core.user_results.result
      let counts = tweet.counts
      let created = time.format_ms(tweet.details.created_at_ms, "%Y-%m-%dT%H:%M:%S", utc: true)?
      let author = {user_id: user.rest_id, screen_name: user.core.screen_name, name: user.core.name, profile_image_url: null, verified: user.verification.is_blue_verified, followers_count: user.relationship_counts.followers}
      let metrics = {likes: counts.favorite_count, retweets: counts.retweet_count, replies: counts.reply_count, bookmarks: counts.bookmark_count, views: 0}
      let record: Map[Any] = {
        tweet_id: tweet.rest_id, sort_index: tweet.rest_id, status: "available", created_at: f"{created}.000Z",
        full_text: tweet.details.full_text, lang: tweet.legacy.lang, source: null, conversation_id: ROOT,
        in_reply_to_tweet_id: if tweet.reply_to_results != null { tweet.reply_to_results.rest_id } else { null }, in_reply_to_user_id: if tweet.reply_to_user_results != null { tweet.reply_to_user_results.rest_id } else { null },
        author, metrics, entities: {urls: [], hashtags: [], mentions: [{screen_name: m.screen_name} for m in tweet.mention_entities]},
        media: [], quoted_tweet: null, card: null, folder_ids: [], observed_at: AT, first_seen_at: AT, raw_tweet: raw,
      }
      parsed += [record]
    }
  }
  guard !parsed.is_empty() else { fail "Conversation fixture produced no records" }
  parsed
}

let parsed = records()?
let output = fp"{args[0]}"
var samples: List[Map[Int]] = []
tempdir dir {
  for iteration in range(5) {
    let batch: List[Map[Any]] = collect {
      for i in range(500) {
        var row = parsed[i % parsed.len()]
        row["tweet_id"] = f"{9000000000000000 + i}"
        yield row
      }
    }
    let path = dir / f"export-{iteration}.json"
    let data = json.encode({records: batch, exportedAt: AT})?
    path.write_new(data)?
    let restored = json.read(path)?.require(Restored)?.records
    guard restored.len() == 500 else { eprint "Export changed record count"; exit 1 }
    for i in range(500) {
      guard restored[i].tweet_id == f"{9000000000000000 + i}" else { eprint f"Export changed record {i}"; exit 1 }
    }
    samples += [{bytes: data.byte_len(), records: 500, work: 500}]
  }
}
output.write_atomic(json.encode({name: "x-export", samples})? + "\n")?
