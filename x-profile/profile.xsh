##! Decode X profile timelines without descending into quoted posts.

## Geoffrey Huntley's numeric account ID.
export const USER = "14961859"
## Independently paginated profile tabs.
export enum Feed: Str { Originals = "UserOriginalsTimeline", Replies = "UserRepliesTimeline", Reposts = "UserRepostsTimeline" }

## Replay in a stable order.
export const FEEDS: List[Feed] = [Originals, Replies, Reposts]

## Use the observed operation for both the network filter and the checkpoint.
export pure operation(feed: Feed) -> Str {
  match feed {
    Originals => "UserOriginalsTimeline"
    Replies => "UserRepliesTimeline"
    Reposts => "UserRepostsTimeline"
  }
}

enum Instruction: Str {
  Add = "TimelineAddEntries", Pin = "TimelinePinEntry", Replace = "TimelineReplaceEntry",
  Clear = "TimelineClearCache", Terminate = "TimelineTerminateTimeline", Alert = "TimelineShowAlert"
}
enum Entry: Str { Item = "TimelineTimelineItem", Conversation = "TimelineTimelineModule", Cursor = "TimelineTimelineCursor" }
enum ItemKind: Str { SuggestedUser = "TimelineUser", ShowMore = "TimelineTimelineCursor", Tweet = "TimelineTweet" }

type Page = {rows: List[Any], ended: Bool}

## Last committed page and its continuation.
export type Head = {page: Int, cursor: Str, ended: Bool}

pure page(body: Any) -> Result[Page, Error] {
  fail "GraphQL error" if json.get(body, ["errors"], []) != []
  let instructions = json.get(body, ["data","user","result","timeline","timeline","instructions"])?.require(List[Any])?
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

## Select only posts authored or reposted by this account.
export pure posts(entry: Any) -> Result[List[Any], Error] {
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
    let author = json.get(tweet, ["legacy","user_id_str"])?.require(Str)?
    if author == USER {
      found += [tweet]
    }
  }
  Ok(found)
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
