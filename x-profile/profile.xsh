##! Decode X profile timelines without descending into quoted posts.

## Geoffrey Huntley's numeric account ID.
export const USER = "14961859"
## Observed GraphQL operations.
export enum Feed: Str { Originals = "UserOriginalsTimeline", Replies = "UserRepliesTimeline", Reposts = "UserRepostsTimeline", Detail = "TweetDetail" }

## Replay in a stable order.
export const FEEDS: List[Feed] = [Originals, Replies, Reposts]

## Use the observed operation for both the network filter and the checkpoint.
export pure operation(feed: Feed) -> Str {
  match feed {
    Originals => "UserOriginalsTimeline"
    Replies => "UserRepliesTimeline"
    Reposts => "UserRepostsTimeline"
    Detail => "TweetDetail"
  }
}

enum Instruction: Str {
  Add = "TimelineAddEntries", Pin = "TimelinePinEntry", Replace = "TimelineReplaceEntry",
  Clear = "TimelineClearCache", Terminate = "TimelineTerminateTimeline", Alert = "TimelineShowAlert"
}
enum Entry: Str { Item = "TimelineTimelineItem", Conversation = "TimelineTimelineModule", Cursor = "TimelineTimelineCursor" }
enum ItemKind: Str { SuggestedUser = "TimelineUser", ShowMore = "TimelineTimelineCursor", Tweet = "TimelineTweet", Tombstone = "TimelineTombstone" }

type Page = {rows: List[Any], ended: Bool}

## Last committed page and its continuation.
export type Head = {page: Int, cursor: Str, ended: Bool}

pure page(body: Any) -> Result[Page, Error] {
  fail "GraphQL error" if json.get(body, ["errors"], []) != []
  let instructions = json.get(body, ["data","user","result","timeline","timeline","instructions"])?.require(List[Any])?
  decode(instructions)
}

pure decode(instructions: List[Any]) -> Result[Page] {
  var ended = false
  var rows: List[Any] = []
  for instruction in instructions {
    match json.get(instruction, ["type"])?.require(Instruction)? {
      Add => rows += json.get(instruction, ["entries"])?.require(List[Any])?
      Pin | Replace => rows += [json.get(instruction, ["entry"])?]
      Terminate => {
        if json.get(instruction, ["direction"])?.require(Str)? == "Bottom" { ended = true }
      }
      Clear | Alert => ()
    }
  }
  Ok(Page(rows:, ended:))
}

## Flatten supported instructions and reject partial GraphQL results.
export pure entries(body: Any) -> Result[List[Any], Error] {
  Ok(page(body)?.rows)
}

## Read top-level tweets including conversation context for parent links.
export pure tweets(entry: Any) -> Result[List[Any], Error] {
  let content = json.get(entry, ["content"])?
  let kind = json.get(content, ["entryType"])?.require(Entry)?
  var items: List[Any] = []
  if kind == .Item {
    items += [json.get(content, ["itemContent"])?]
  } else if kind == .Conversation {
    for row in json.get(content, ["items"])?.require(List[Any])? {
      items += [json.get(row, ["item","itemContent"])?]
    }
  }
  var found: List[Any] = []
  for item in items {
    continue unless json.get(item, ["itemType"])?.require(ItemKind)? == .Tweet
    let result = json.get(item, ["tweet_results","result"])?
    let tweet = json.get(result, ["tweet"], result)
    found += [tweet]
  }
  Ok(found)
}

## Select only posts authored or reposted by this account.
export pure posts(entry: Any) -> Result[List[Any], Error] {
  var owned: List[Any] = []
  for tweet in tweets(entry)? {
    if json.get(tweet, ["legacy","user_id_str"])?.require(Str)? == USER {
      owned += [tweet]
    }
  }
  Ok(owned)
}

## Only a positive bottom termination ends a feed. Never advance over an unparsed page.
export pure advance(head: Head, body: Any) -> Result[Head, Error] {
  fail "feed already ended" if head.ended
  let decoded = page(body)?
  let ended = decoded.ended
  var bottom = ""
  var found = 0
  for entry in decoded.rows {
    if json.get(entry, ["content","cursorType"], "") == "Bottom" {
      fail "multiple bottom cursors" unless bottom == ""
      bottom = json.get(entry, ["content","value"])?.require(Str)?
    }
    for post in posts(entry)? {
      let id = json.get(post, ["rest_id"])?.require(Str)?
      fail "empty post ID" if id == ""
      found += 1
    }
  }
  fail "empty page without bottom termination" if !ended and found == 0
  fail "missing or stalled cursor" if !ended and (bottom == "" or bottom == head.cursor)
  Ok(Head(page: head.page + 1, cursor: bottom, ended:))
}

error DetailError = Missing | WrongPost | Rejected

## Recover only the requested post from a conversation, preserving explicit unavailability.
export pure focal(body: Any, id: Str) -> Result[Str?, Error] {
  return Err(DetailError.Rejected(f"GraphQL error for {id}")) if json.get(body, ["errors"], []) != []
  let instructions = json.get(body, ["data","threaded_conversation_with_injections_v2","instructions"])?.require(List[Any])?
  for instruction in instructions {
    for entry in json.get(instruction, ["entries"], []).require(List[Any])? {
      continue unless json.get(entry, ["entryId"], "") == f"tweet-{id}"
      if json.get(entry, ["content","itemContent","itemType"])?.require(ItemKind)? == .Tombstone or json.get(entry, ["content","itemContent","tweet_results"], null) == {} {
        return Ok(null)
      }
      for post in posts(entry)? {
        if json.get(post, ["rest_id"], "") == id { return Ok(json.encode(post)?) }
      }
      return Err(DetailError.WrongPost(f"unexpected author or ID for {id}"))
    }
  }
  Err(DetailError.Missing(f"missing focal entry for {id}"))
}

## Search samples may be empty and only an explicit bottom ends pagination.
export type Sample = {matches: Map[Any], ended: Bool}

## Validate the observed search before comparing its IDs to the offline export.
export pure sample(url: Str, query: Str, body: Any) -> Result[Sample, Error] {
  fail "unexpected search URL" unless rx"^https://x\.com/i/api/graphql/[A-Za-z0-9_-]+/SearchTimeline\?variables=".matches(url)
  let variables = json.decode(url.split("?variables=")[1].split("&")[0].percent_decode()?)?
  fail "wrong search" unless json.get(variables, ["rawQuery"])? == query and json.get(variables, ["product"])? == "Latest" and json.get(variables, ["cursor"], "") == ""
  fail "GraphQL error" if json.get(body, ["errors"], []) != []
  let instructions = json.get(body, ["data","search_by_raw_query","search_timeline","timeline","instructions"])?.require(List[Any])?
  let page = decode(instructions)?
  var matches: Map[Any] = {}
  for entry in page.rows {
    for post in posts(entry)? {
      let id = json.get(post, ["rest_id"])?.require(Str)?
      fail "invalid search ID" unless rx"^[0-9]{1,20}$".matches(id)
      matches[id] = post
    }
  }
  fail "empty search without termination" if matches.len() == 0 and !page.ended
  Ok(Sample(matches:, ended: page.ended))
}

type Response = {url: Str, body: Str}

## Bind the cached response to its window on every replay.
export pure window(raw: Str, since: Str, end_date: Str) -> Result[Sample, Error] {
  let response = json.decode(raw)?.require(Response)?
  let query = f"from:GeoffreyHuntley since:{since} until:{end_date}"
  sample(response.url, query, json.decode(response.body)?)
}
