use command
use support

test watched_parse_defaults_out_and_lowercases_username {
  let parsed = command.parse_argv(["watched", "SomeUser", "--out", "out.csv"])?
  assert parsed.kind == "watched"
  let watched = parsed.watched ?? command.WatchedOptions(username: "", out: "", pause_ms: 0, rate: 0, cdp_url: null)
  assert watched.username == "someuser", watched.username
  assert watched.out == "out.csv"
  assert watched.pause_ms == 250 and watched.rate == 0 and watched.cdp_url == null
  let defaulted = command.parse_argv(["watched", "SomeUser"])?
  assert (defaulted.watched?.out ?? "") == "someuser-watched.csv"
  let with_env = command.parse_argv(["watched", "some-user", "--cdp-url", "http://127.0.0.1:9222"])?
  assert (with_env.watched?.cdp_url ?? "") == "http://127.0.0.1:9222"
}

test watched_parse_rejects_missing_and_invalid_arguments {
  for argv in [
    ["watched"],
    ["watched", "a/b"],
    ["watched", "some-user", "extra"],
    ["watched", "some-user", "--concurrency", "4"],
    ["watched", "some-user", "--pause-ms", "bad"],
    ["watched", "some-user", "--rate", "101"],
  ] {
    match command.parse_argv(argv) {
      Ok(_) => fail f"expected usage error for {argv.join(" ")}"
      Err(error) => assert "Usage:" in error.message, error.message
    }
  }
}

test watched_writes_csv_across_pages { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  support.route_watched_page(scenario, "https://letterboxd.com/some-user/films/", [
    {title: "The Good, the Bad and the Ugly", ratingHalves: 8, href: "https://letterboxd.com/film/the-good-the-bad-and-the-ugly/"},
    {title: "By the Stream", ratingHalves: 7, href: "https://letterboxd.com/film/by-the-stream/"},
  ], true)?
  support.route_watched_page(scenario, "https://letterboxd.com/some-user/films/page/2/", [
    {title: "Unrated", ratingHalves: null, href: "https://letterboxd.com/film/unrated/"},
  ], false)?
  let out = dir / "watched.csv"
  let ran = support.run_scenario(ctx, scenario, ["watched", "some-user", "--out", out.display()])?
  assert ran.code == 0, ran.err
  assert ran.out == f"Wrote 3 watched film(s) to {out.display()}\n", ran.out
  assert out.read_text()? == "title,rating\n\"The Good, the Bad and the Ugly\",4\nBy the Stream,3.5\nUnrated,\n", out.read_text()?
  assert "Reading https://letterboxd.com/some-user/films/" in ran.err
  assert "Reading https://letterboxd.com/some-user/films/page/2/" in ran.err
  let lines = request_lines(scenario)?
  var first_count = 0
  var second_count = 0
  for line in lines {
    if line == "watched-page https://letterboxd.com/some-user/films/" { first_count += 1 }
    if line == "watched-page https://letterboxd.com/some-user/films/page/2/" { second_count += 1 }
  }
  assert first_count == 1 and second_count == 1, lines.join("\n")
}

proc request_lines(scenario: Path) -> Result[List[Str], Error] {
  let file = scenario / "requests"
  if !file.exists()? { return Ok([]) }
  Ok(file.read_lines()?)
}

proc count_requests(lines: List[Str], prefix: Str) -> Int {
  var total = 0
  for line in lines { if line.starts_with(prefix) { total += 1 } }
  total
}

test watched_missing_page_reports_error_and_writes_nothing { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  let out = dir / "watched.csv"
  let ran = support.run_scenario(ctx, scenario, ["watched", "some-user", "--out", out.display()])?
  assert ran.code == 1, ran.out
  assert "Letterboxd returned HTTP 404 for https://letterboxd.com/some-user/films/" in ran.err, ran.err
  assert !out.exists()?
}
