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
  match parsed {
    cli_args.Run(options) => {
      assert options.id == 7
      assert options.format == .Json
      assert options.out == "hn.json"
    }
    else => { fail "expected archive request" }
  }
  assert cli_args.parse(["7", "--format=xml"]) is Err(_)
  assert cli_args.parse(["7", "8"]) is Err(_)
  assert cli_args.parse(["7", "--out"]) is Err(_)
  assert cli_args.parse(["7", "--out=x", "--out=y"]) is Err(_)
}
