use bookmark
use store

type Case = {json: Str, valid: Bool}

test required_fields_match_reference_cases { |ctx|
  let fixture = path.absolute(ctx.file)?.parent().parent() / "fixtures/bookmarks.json"
  let cases = json.read(fixture)?.require(List[Case])?
  for item in cases {
    let result = bookmark.decode(store.Post(json: item.json, raw_tweet: null))
    assert (result is Ok(_)) == item.valid, item.json
  }
}
