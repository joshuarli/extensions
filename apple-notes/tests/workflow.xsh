use tansu

test import_and_resume { |ctx|
  let dir = test.temp_dir(ctx, name: "notes")?
  let _ = run.text node tests/import.mjs $dir
}

test server_and_token_validation {
  assert tansu.connection("https://EXAMPLE.org:443/", " tansu_example\n")?.origin == "https://example.org"
  assert tansu.connection("http://localhost:8123", "tansu_example")?.origin == "http://localhost:8123"
  for server in ["nope", "http://example.org", "https://user@example.org", "https://example.org/path", "https://example.org/?other"] {
    assert tansu.connection(server, "tansu_example") is Err(_)
  }
  assert tansu.connection("https://example.org", "bad") is Err(_)
}
