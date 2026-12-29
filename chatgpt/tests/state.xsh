use state

type Fixture = {text: Str, valid: Bool}

test checkpoint_validation {
  let original = state.empty("acct-1")
  assert state.decode("{\"format\":\"chatgpt-archive-state\",\"version\":1,\"accountId\":\"acct-1\",\"scopes\":{\"active\":{\"complete\":false,\"scanned\":0},\"archived\":{\"complete\":false,\"scanned\":0}}}") == original
  assert state.decode("not json") == null
  assert state.decode("{}") == null
  assert state.decode("{\"format\":\"chatgpt-archive-state\",\"version\":1,\"accountId\":\"a\",\"scopes\":{\"active\":{\"complete\":true,\"scanned\":-1},\"archived\":{\"complete\":false,\"scanned\":0}}}") == null
  let fractional = "{\"format\":\"chatgpt-archive-state\",\"version\":1.0,\"accountId\":\"a\",\"scopes\":{\"active\":{\"complete\":true,\"scanned\":1.5},\"archived\":{\"complete\":false,\"scanned\":0}}}"
  assert state.decode(fractional) != null
}

test shared_checkpoints { |ctx|
  let file = path.absolute(ctx.file)?.parent().parent() / "fixtures/checkpoints.json"
  let cases = json.read(file)?.require(List[Any])?
  for item in cases {
    let fixture = item.require(Fixture)?
    assert (state.decode(fixture.text) != null) == fixture.valid, fixture.text
  }
}

test persisted_checkpoints { |ctx|
  tempdir dir {
    let file = dir / "state.json"
    let value = state.State(account_id: "acct", active: state.Checkpoint(complete: true, scanned: 12.0), archived: state.Checkpoint(complete: false, scanned: 3.0))
    assert state.read(file, "acct")? == state.empty("acct")
    state.write(file, value)
    assert state.read(file, "acct")? == value
    let expected = path.absolute(ctx.file)?.parent().parent() / "fixtures/checkpoint-state.json"
    assert file.read_text()? == expected.read_text()?
    assert state.read(file, "other") is Err(_)
    file.write("broken")
    assert state.read(file, "acct") is Err(_)
  }
}
