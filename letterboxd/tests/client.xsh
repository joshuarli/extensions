use client
use control
use support

proc slug_file(dir: Path, text: Str) -> Result[Path, Error] {
  let path = dir / "slugs.txt"
  path.write(text)?
  Ok(path)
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

test client_fetches_a_film_from_slugs_file_and_saves_it { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  let fixtures = support.fixtures_of(ctx)?
  support.route_film(scenario, fixtures, "companion-2025")?
  let list = slug_file(dir, "# comment\ncompanion-2025\n")?
  let out = dir / "out"
  let ran = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display()])?
  assert ran.code == 0, ran.err
  assert ran.out == f"Saved 1 film metadata record(s); archive has 1 at {(out / "letterboxd.sqlite").display()}\n", ran.out
  assert "Reading https://letterboxd.com/film/companion-2025/" in ran.err
  assert support.archive_count(out)? == 1
  let lines = request_lines(scenario)?
  assert "navigate https://letterboxd.com/" in lines
  assert count_requests(lines, "film https://letterboxd.com/film/companion-2025/") == 1
}

test client_skips_slugs_already_in_the_archive { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  let fixtures = support.fixtures_of(ctx)?
  support.route_film(scenario, fixtures, "companion-2025")?
  let list = slug_file(dir, "companion-2025\n")?
  let out = dir / "out"
  let first = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display()])?
  assert first.code == 0, first.err
  let before = count_requests(request_lines(scenario)?, "film https://letterboxd.com/film/companion-2025/")
  let second = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display()])?
  assert second.code == 0, second.err
  assert "Skipping already archived https://letterboxd.com/film/companion-2025/" in second.err
  assert second.out.starts_with("Saved 0 film metadata record(s); archive has 1"), second.out
  assert count_requests(request_lines(scenario)?, "film https://letterboxd.com/film/companion-2025/") == before
}

test client_refreshes_an_expired_session_and_retries { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  let fixtures = support.fixtures_of(ctx)?
  support.route_film(scenario, fixtures, "companion-2025")?
  support.add_film_fault(scenario, "companion-2025", "session", "Letterboxd returned HTTP 429 for https://letterboxd.com/film/companion-2025/")?
  let list = slug_file(dir, "companion-2025\n")?
  let out = dir / "out"
  let ran = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display()])?
  assert ran.code == 0, ran.err
  assert "Letterboxd session expired; refreshing browser clearance with a real navigation." in ran.err
  assert "Waiting 0s for the session to recover before retrying." in ran.err
  assert support.archive_count(out)? == 1
  let lines = request_lines(scenario)?
  assert count_requests(lines, "navigate https://letterboxd.com/films/") == 1
  assert count_requests(lines, "film https://letterboxd.com/film/companion-2025/") == 2
}

test client_gives_up_when_sign_in_keeps_redirecting { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  support.route_film_failure(scenario, "companion-2025", "session", "Letterboxd redirected to sign-in for a public page. Sign-in is required for this route.")?
  let list = slug_file(dir, "companion-2025\n")?
  let out = dir / "out"
  let ran = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display()])?
  assert ran.code == 1, ran.out
  assert "Letterboxd redirected to sign-in for a public page. Sign-in is required for this route." in ran.err
  assert support.archive_count(out)? == 0
  let lines = request_lines(scenario)?
  assert count_requests(lines, "navigate https://letterboxd.com/films/") == 2
  assert count_requests(lines, "film https://letterboxd.com/film/companion-2025/") == 3
}

test client_retries_server_errors_up_to_the_limit_then_fails { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  support.route_film_failure(scenario, "companion-2025", "server", "Letterboxd returned HTTP 500 for https://letterboxd.com/film/companion-2025/")?
  let list = slug_file(dir, "companion-2025\n")?
  let out = dir / "out"
  let ran = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display()])?
  assert ran.code == 1, ran.out
  assert "Letterboxd returned a server error; retrying in 0.001s." in ran.err
  assert "Letterboxd returned HTTP 500 for https://letterboxd.com/film/companion-2025/" in ran.err
  assert support.archive_count(out)? == 0
  assert count_requests(request_lines(scenario)?, "film https://letterboxd.com/film/companion-2025/") == 2
}

test client_waits_for_a_cloudflare_challenge_to_clear_and_shows_and_hides { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  let fixtures = support.fixtures_of(ctx)?
  support.route_film(scenario, fixtures, "companion-2025")?
  support.add_film_fault(scenario, "companion-2025", "challenge")?
  support.route_challenge_state(scenario, true)?
  let list = slug_file(dir, "companion-2025\n")?
  let out = dir / "out"
  let ran = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display()], {
    LETTERBOXD_TEST_CHALLENGE_WAIT: "100",
    LETTERBOXD_TEST_CHALLENGE_POLL: "10",
  })?
  assert ran.code == 0, ran.err
  assert "Letterboxd is showing a Cloudflare check. Complete it in the browser window; waiting up to 0.1s." in ran.err
  assert support.archive_count(out)? == 1
  let lines = request_lines(scenario)?
  var shown = 0
  var hidden = 0
  var checked = 0
  for line in lines {
    if line == "show https://letterboxd.com/film/companion-2025/" { shown += 1 }
    if line == "hide" { hidden += 1 }
    if line.starts_with("check https://letterboxd.com/film/companion-2025/") { checked += 1 }
  }
  assert shown == 1 and hidden == 1 and checked >= 1
  assert count_requests(lines, "film https://letterboxd.com/film/companion-2025/") == 2
}

test client_challenge_timeout_stops_with_the_challenge_reason { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  let fixtures = support.fixtures_of(ctx)?
  support.route_film(scenario, fixtures, "companion-2025")?
  support.add_film_fault(scenario, "companion-2025", "challenge")?
  support.route_challenge_state(scenario, false)?
  let list = slug_file(dir, "companion-2025\n")?
  let out = dir / "out"
  let ran = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display()], {
    LETTERBOXD_TEST_CHALLENGE_WAIT: "50",
    LETTERBOXD_TEST_CHALLENGE_POLL: "10",
  })?
  assert ran.code == 1, ran.out
  assert "Letterboxd is showing a Cloudflare check." in ran.err
  assert "Letterboxd returned a Cloudflare challenge. Open the public site in the attached browser and retry." in ran.err
  assert support.archive_count(out)? == 0
  let lines = request_lines(scenario)?
  assert count_requests(lines, "show https://letterboxd.com/film/companion-2025/") == 1
  assert count_requests(lines, "hide") == 1
}

test client_one_failed_film_does_not_discard_other_results { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  let fixtures = support.fixtures_of(ctx)?
  support.route_film(scenario, fixtures, "companion-2025")?
  support.route_film_error(scenario, "missing-you-2025", "Letterboxd returned HTTP 500 for https://letterboxd.com/film/missing-you-2025/")?
  let list = slug_file(dir, "companion-2025\nmissing-you-2025\n")?
  let out = dir / "out"
  let ran = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display(), "--concurrency", "4"])?
  assert ran.code == 1, ran.out
  assert "Letterboxd returned HTTP 500 for https://letterboxd.com/film/missing-you-2025/" in ran.err
  assert support.archive_count(out)? == 1
  let lines = request_lines(scenario)?
  assert count_requests(lines, "film https://letterboxd.com/film/companion-2025/") == 1
  assert count_requests(lines, "film https://letterboxd.com/film/missing-you-2025/") == 1
}

test client_refuses_redirects_outside_letterboxd_and_reports_http_status { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  support.route_film_error(scenario, "companion-2025", "Letterboxd redirected outside https://letterboxd.com: https://example.com")?
  let list = slug_file(dir, "companion-2025\n")?
  let out = dir / "out"
  let outside = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display()])?
  assert outside.code == 1, outside.out
  assert "Letterboxd redirected outside https://letterboxd.com: https://example.com" in outside.err, outside.err
  support.route_film_error(scenario, "companion-2025", "Letterboxd returned HTTP 404 for https://letterboxd.com/film/companion-2025/")?
  let not_found = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display()])?
  assert not_found.code == 1, not_found.out
  assert "Letterboxd returned HTTP 404 for https://letterboxd.com/film/companion-2025/" in not_found.err, not_found.err
}

test client_expands_truncated_reviews_through_the_full_text_endpoint { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  let fixtures = support.fixtures_of(ctx)?
  support.route_film(scenario, fixtures, "ne-zha-2")?
  let list = slug_file(dir, "ne-zha-2\n")?
  let out = dir / "out"
  let ran = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display()])?
  assert ran.code == 0, ran.err
  let body = support.film_review_body(out, 882745, "810476685")? ?? ""
  assert body.byte_len() > 1000, body
  assert "a pedestal as well" in body
}

test client_validates_rate_and_concurrency_before_opening_a_tab {
  let run_ = control.start(0)?
  let fast_rate = {...client.DEFAULT_TIMING, rate: 101}
  let rate_message = match client.connect(run_, "http://127.0.0.1:1", fast_rate) {
    Ok(session) => {
      let _ = client.close(session)
      fail "expected rate rejection"
    }
    Err(error) => error.message
  }
  assert rate_message == "Request rate must be between 0 (unlimited) and 100 per second.", rate_message
  let fast_concurrency = {...client.DEFAULT_TIMING, film_concurrency: 17}
  let concurrency_message = match client.connect(run_, "http://127.0.0.1:1", fast_concurrency) {
    Ok(session) => {
      let _ = client.close(session)
      fail "expected concurrency rejection"
    }
    Err(error) => error.message
  }
  assert concurrency_message == "Film concurrency must be an integer between 1 and 16.", concurrency_message
}

test client_reports_failures_and_keeps_the_archive { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  support.route_film_error(scenario, "companion-2025", "network down")?
  let list = slug_file(dir, "companion-2025\n")?
  let out = dir / "out"
  let ran = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display()])?
  assert ran.code == 1, ran.out
  assert "network down" in ran.err, ran.err
  assert support.archive_count(out)? == 0
}

proc four_film_scenario(ctx: TestContext, scenario: Path) -> Result[List[Str], Error] {
  let fixtures = support.fixtures_of(ctx)?
  support.route_film(scenario, fixtures, "companion-2025")?
  support.route_film(scenario, fixtures, "missing-you-2025")?
  support.route_film(scenario, fixtures, "ne-zha-2")?
  support.route_synthetic_film(scenario, "fourth-2025", "companion-2025", 404)?
  Ok(["companion-2025", "missing-you-2025", "ne-zha-2", "fourth-2025"])
}

proc count_lines_containing(lines: List[Str], text: Str) -> Int {
  var total = 0
  for line in lines { if text in line { total += 1 } }
  total
}

test batch_session_429_uses_one_navigate_and_one_wait_then_stores_all_films { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  let slugs = four_film_scenario(ctx, scenario)?
  for slug in slugs {
    support.add_film_fault(scenario, slug, "session", f"Letterboxd returned HTTP 429 for https://letterboxd.com/film/{slug}/")?
  }
  let list = slug_file(dir, "companion-2025\nmissing-you-2025\nne-zha-2\nfourth-2025\n")?
  let out = dir / "out"
  let ran = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display(), "--concurrency", "4"])?
  assert ran.code == 0, ran.err
  assert support.archive_count(out)? == 4
  let lines = request_lines(scenario)?
  assert count_requests(lines, "navigate https://letterboxd.com/films/") == 1
  assert count_lines_containing(lines, "films ") == 2
  assert count_lines_containing(ran.err.split("\n"), "Waiting 0s for the session to recover before retrying.") == 1
  assert count_lines_containing(ran.err.split("\n"), "Letterboxd session expired; refreshing browser clearance with a real navigation.") == 1
  for slug in slugs {
    assert count_requests(lines, f"film https://letterboxd.com/film/{slug}/") == 2, slug
  }
}

test session_recovery_exhaustion_reports_error_and_keeps_read_films { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  let fixtures = support.fixtures_of(ctx)?
  support.route_film(scenario, fixtures, "companion-2025")?
  support.route_film_failure(scenario, "missing-you-2025", "session", "Letterboxd redirected to sign-in for a public page. Sign-in is required for this route.")?
  let list = slug_file(dir, "companion-2025\nmissing-you-2025\n")?
  let out = dir / "out"
  let ran = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display(), "--concurrency", "4"])?
  assert ran.code == 1, ran.out
  assert "Letterboxd redirected to sign-in for a public page. Sign-in is required for this route." in ran.err
  assert support.archive_count(out)? == 1
  let lines = request_lines(scenario)?
  assert count_requests(lines, "navigate https://letterboxd.com/films/") == 2
  assert count_lines_containing(ran.err.split("\n"), "Waiting 0s for the session to recover before retrying.") == 2
  assert count_requests(lines, "film https://letterboxd.com/film/companion-2025/") == 1
  assert count_requests(lines, "film https://letterboxd.com/film/missing-you-2025/") == 3
}

test stop_signal_during_session_backoff_ends_promptly { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  support.route_film_failure(scenario, "companion-2025", "session", "Letterboxd returned HTTP 429 for https://letterboxd.com/film/companion-2025/")?
  let list = slug_file(dir, "companion-2025\n")?
  let out = dir / "out"
  let script = r"""xsh=$1
knobs=$2
shift 2
scenario=$LETTERBOXD_TEST_SCENARIO
"$xsh" "$knobs" -- "$@" > "$scenario/stdout" 2> "$scenario/stderr" &
pid=$!
i=0
while [ "$i" -lt 100 ]; do
  if grep -q "Waiting 5s for the session to recover before retrying." "$scenario/stderr" 2>/dev/null; then break; fi
  sleep 0.1
  i=$((i+1))
done
started=$(date +%s)
kill -INT "$pid"
wait "$pid"
code=$?
ended=$(date +%s)
printf 'exit=%s elapsed=%s\n' "$code" "$((ended-started))"
if [ "$((ended-started))" -le 2 ]; then echo prompt=yes; else echo prompt=no; fi
cat "$scenario/stdout"
cat "$scenario/stderr" >&2
"""
  let ran = support.run_signal(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display()], script, {
    LETTERBOXD_TEST_RECOVERY: "5000,5000",
    LETTERBOXD_TEST_PACE: "100",
  })?
  assert ran.code == 0, ran.err
  assert "exit=130" in ran.out, ran.out
  assert "prompt=yes" in ran.out, ran.out
  assert "Stopping after the current film." in ran.err, ran.err
  assert "Interrupted. Saved data is kept; re-running resumes." in ran.err, ran.err
  assert support.archive_count(out)? == 0
  assert count_requests(request_lines(scenario)?, "navigate https://letterboxd.com/films/") == 1
}

test batch_cloudflare_challenge_shows_and_hides_once_then_retries_all { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  let slugs = four_film_scenario(ctx, scenario)?
  for slug in slugs { support.add_film_fault(scenario, slug, "challenge")? }
  support.route_challenge_state(scenario, true)?
  let list = slug_file(dir, "companion-2025\nmissing-you-2025\nne-zha-2\nfourth-2025\n")?
  let out = dir / "out"
  let ran = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display(), "--concurrency", "4"])?
  assert ran.code == 0, ran.err
  assert support.archive_count(out)? == 4
  let lines = request_lines(scenario)?
  assert count_requests(lines, "show https://letterboxd.com/film/companion-2025/") == 1
  assert count_requests(lines, "hide") == 1
  assert count_requests(lines, "check https://letterboxd.com/film/companion-2025/") >= 1
  assert count_lines_containing(lines, "films ") == 2
  for slug in slugs {
    assert count_requests(lines, f"film https://letterboxd.com/film/{slug}/") == 2, slug
  }
}
