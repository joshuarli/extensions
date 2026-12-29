use arguments

type Case = {argv: List[Str], values: Map[Str]?, flags: List[Str]?, positional: List[Str]?, error: Str?}

test shared_argument_cases { |ctx|
  let cases = json.read(path.absolute(ctx.file)?.parent() / "arguments.json")?.require(List[Case])?
  for case in cases {
    let parsed = arguments.parse(case.argv, ["out"], ["portable"])
    if case.error != null {
      match parsed {
        Err(e) => assert e.message == case.error
        Ok(_) => fail "accepted invalid arguments"
      }
    } else {
      let result = parsed?
      assert result.values == case.values
      assert result.flags == case.flags
      assert result.positional == case.positional
    }
  }
}
