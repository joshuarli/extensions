use cli_args

test numeric_identifiers_are_bounded {
  assert cli_args.numeric_id("7") == 7
  assert cli_args.numeric_id("9007199254740991") == 9007199254740991
  for input in ["0", "01", "1.5", "9007199254740992", "99999999999999999999999"] {
    assert cli_args.numeric_id(input) == null
  }
}

test options_and_errors {
  let parsed = cli_args.parse(["7", "--format=json", "--out", "hn.json"])?
  if let .Run(options) = parsed {
    assert options.id == 7
    assert options.format == .Json
    assert options.out == "hn.json"
  } else {
    fail "expected archive request"
  }

  assert cli_args.parse(["7", "--format=xml"]) is Err(_)
  assert cli_args.parse(["7", "8"]) is Err(_)
  assert cli_args.parse(["7", "--out"]) is Err(_)
  assert cli_args.parse(["7", "--out=x", "--out=y"]) is Err(_)
}

test validates_item_urls {
  assert cli_args.parse(["https://NEWS.ycombinator.com:443/item?a=1&%69d=%37#top"]) == cli_args.parse(["7"])
  for url in ["http://news.ycombinator.com/item?id=7", "https://name@news.ycombinator.com/item?id=7", "https://news.ycombinator.com.evil.test/item?id=7", "https://news.ycombinator.com/item/?id=7", "https://news.ycombinator.com/item?id=7&id=8", "https://news.ycombinator.com/item?id=01"] {
    assert cli_args.parse([url]) is Err(_)
  }
}
