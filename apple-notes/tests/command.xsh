use command

type Case = {argv: List[Str], kind: Str?, error: Str?}

test shared_arguments { |ctx|
  let cases = json.read(path.absolute(ctx.file)?.parent() / "arguments.json")?.require(List[Case])?
  for item in cases {
    match command.parse(item.argv) {
      Ok(parsed) => {
        let actual = if parsed.kind == .Help { "help" } else if parsed.kind == .List { "list" } else { "import" }
        assert actual == item.kind and item.error == null
      }
      Err(error) => assert item.kind == null and error.message == item.error
    }
  }
}

test arguments {
  let parsed = command.parse(["--server", "https://notes.example.com", "--token-file=t", "--folder", "Work"])?
  assert parsed.kind == .Import and parsed.server == "https://notes.example.com" and parsed.token_file == "t" and parsed.folder == "Work"
  assert command.parse(["--list"])?.kind == .List
  assert command.parse([])?.kind == .Help
  assert command.parse(["--bad", "--help"])?.kind == .Help
  assert command.parse(["--server", "https://notes.example.com"]) is Err(_)
  assert command.parse(["--list", "--server", "https://notes.example.com"]) is Err(_)
  assert command.parse(["--list", "--list"]) is Err(_)
  assert command.parse(["--folder="]) is Err(_)
  assert command.parse(["--", "--list"]) is Err(_)
  assert command.parse(["-list"])?.kind == .List
  assert command.parse(["--server=a=b", "--token-file=x"])?.server == "a=b"
}
