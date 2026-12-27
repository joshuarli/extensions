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
  assert count_requests(lines, "fetch https://letterboxd.com/film/companion-2025/") >= 2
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
  let before = request_lines(scenario)?
  let second = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display()])?
  assert second.code == 0, second.err
  assert "Skipping already archived https://letterboxd.com/film/companion-2025/" in second.err
  assert second.out.starts_with("Saved 0 film metadata record(s); archive has 1"), second.out
  assert request_lines(scenario)? == before
}

test client_refreshes_an_expired_session_and_retries { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  let fixtures = support.fixtures_of(ctx)?
  support.route_film(scenario, fixtures, "companion-2025")?
  support.add_fault(scenario, "fetch", support.sha("https://letterboxd.com/film/companion-2025/"), {status: 200, url: "https://letterboxd.com/sign-in/?next=/film/companion-2025/", cfMitigated: null, text: "<html>Sign in</html>"})?
  support.route_navigate(scenario, "https://letterboxd.com/films/", "https://letterboxd.com/films/", null)?
  let list = slug_file(dir, "companion-2025\n")?
  let out = dir / "out"
  let ran = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display()])?
  assert ran.code == 0, ran.err
  assert "Letterboxd session expired; refreshing browser clearance with a real navigation." in ran.err
  assert "Waiting 0s for the session to recover before retrying." in ran.err
  assert support.archive_count(out)? == 1
  let lines = request_lines(scenario)?
  assert "navigate https://letterboxd.com/films/" in lines
  assert count_requests(lines, "fetch https://letterboxd.com/film/companion-2025/") == 4
}

test client_gives_up_when_sign_in_keeps_redirecting { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  let fixtures = support.fixtures_of(ctx)?
  support.route_film(scenario, fixtures, "companion-2025")?
  support.write_route(scenario, "fetch", support.sha("https://letterboxd.com/film/companion-2025/"), {status: 200, url: "https://letterboxd.com/sign-in/", cfMitigated: null, text: "<html>Sign in</html>"})?
  support.route_navigate(scenario, "https://letterboxd.com/films/", "https://letterboxd.com/films/", null)?
  let list = slug_file(dir, "companion-2025\n")?
  let out = dir / "out"
  let ran = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display()])?
  assert ran.code == 1, ran.out
  assert "Letterboxd redirected to sign-in for a public page. Sign-in is required for this route." in ran.err
  assert support.archive_count(out)? == 0
  assert count_requests(request_lines(scenario)?, "navigate https://letterboxd.com/films/") == 2
}

test client_retries_server_errors_up_to_the_limit_then_fails { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  let fixtures = support.fixtures_of(ctx)?
  support.route_film(scenario, fixtures, "companion-2025")?
  support.write_route(scenario, "fetch", support.sha("https://letterboxd.com/film/companion-2025/"), {status: 500, url: "https://letterboxd.com/film/companion-2025/", cfMitigated: null, text: "<html>oops</html>"})?
  let list = slug_file(dir, "companion-2025\n")?
  let out = dir / "out"
  let ran = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display()])?
  assert ran.code == 1, ran.out
  assert "Letterboxd returned a server error; retrying in 0.001s." in ran.err
  assert "Letterboxd returned HTTP 500 for https://letterboxd.com/film/companion-2025/" in ran.err
  assert count_requests(request_lines(scenario)?, "fetch https://letterboxd.com/film/companion-2025/") == 4
}

test client_waits_for_a_cloudflare_challenge_to_clear_and_reloads { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  let fixtures = support.fixtures_of(ctx)?
  support.route_film(scenario, fixtures, "companion-2025")?
  support.route_year(scenario, 2025)?
  let release_url = "https://letterboxd.com/films/year/2025/by/release-earliest/"
  let index_file = scenario / "index.html"
  index_file.write("<div data-item-link=\"/film/companion-2025/\"></div>")?
  let index_url = support.index_base_url(2025, 1)?
  support.route_fetch_file(scenario, index_url, index_file)?
  support.add_fault(scenario, "navigate", support.sha(release_url), {url: release_url, title: "Just a moment...", html: "<html><head><title>Just a moment...</title></head><body></body></html>", status: 200})?
  let challenge_page = {url: release_url, title: "Just a moment...", html: "<html><head><title>Just a moment...</title></head><body></body></html>", status: 200}
  let cleared = {url: release_url, title: "Letterboxd", html: "<html><body>cleared</body></html>", status: 200}
  (scenario / "page.faults").write(json.encode(challenge_page)? + "\n" + json.encode(cleared)? + "\n")?
  let out = dir / "out"
  let ran = support.run_scenario(ctx, scenario, ["films", "--year", "2025", "--month", "1", "--out", out.display(), "--concurrency", "1"], {LETTERBOXD_TEST_CHALLENGE_WAIT: "100", LETTERBOXD_TEST_CHALLENGE_POLL: "10"})?
  assert ran.code == 0, ran.err
  assert "Letterboxd is showing a Cloudflare check. Complete it in the browser window; waiting up to 0.1s." in ran.err
  assert support.archive_count(out)? == 1
}

test client_challenge_timeout_stops_with_the_challenge_reason { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  let fixtures = support.fixtures_of(ctx)?
  support.route_year_pages(scenario, fixtures, 2025)?
  let release_url = "https://letterboxd.com/films/year/2025/by/release-earliest/"
  support.add_fault(scenario, "navigate", support.sha(release_url), {url: release_url, title: "Just a moment...", html: "<html><head><title>Just a moment...</title></head><body></body></html>", status: 200})?
  let out = dir / "out"
  let ran = support.run_scenario(ctx, scenario, ["films", "--year", "2025", "--month", "1", "--out", out.display(), "--concurrency", "1"], {LETTERBOXD_TEST_CHALLENGE_WAIT: "50", LETTERBOXD_TEST_CHALLENGE_POLL: "10"})?
  assert ran.code == 1, ran.out
  assert "Letterboxd is showing a Cloudflare check." in ran.err
  assert "Letterboxd returned a Cloudflare challenge. Open the public site in the attached browser and retry." in ran.err
  assert support.archive_count(out)? == 0
}

test client_refuses_redirects_outside_letterboxd_and_reports_http_status { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  let fixtures = support.fixtures_of(ctx)?
  support.route_film(scenario, fixtures, "companion-2025")?
  let list = slug_file(dir, "companion-2025\n")?
  let out = dir / "out"
  support.write_route(scenario, "fetch", support.sha("https://letterboxd.com/film/companion-2025/"), {status: 200, url: "https://example.com/film/companion-2025/", cfMitigated: null, text: "<html></html>"})?
  let outside = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display()])?
  assert outside.code == 1, outside.out
  assert "Letterboxd redirected outside https://letterboxd.com: https://example.com" in outside.err, outside.err
  support.write_route(scenario, "fetch", support.sha("https://letterboxd.com/film/companion-2025/"), {status: 404, url: "https://letterboxd.com/film/companion-2025/", cfMitigated: null, text: "<html>missing</html>"})?
  let not_found = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display()])?
  assert not_found.code == 1, not_found.out
  assert "Letterboxd returned HTTP 404 for https://letterboxd.com/film/companion-2025/" in not_found.err, not_found.err
}

test client_expands_truncated_reviews_through_the_full_text_endpoint { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  let fixtures = support.fixtures_of(ctx)?
  support.route_film(scenario, fixtures, "ne-zha-2")?
  support.route_full_review(scenario, fixtures, "810476685", "ne-zha-2-review-810476685-full.html")?
  let list = slug_file(dir, "ne-zha-2\n")?
  let out = dir / "out"
  let ran = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display()])?
  assert ran.code == 0, ran.err
  let body = support.film_review_body(out, 882745, "810476685")? ?? ""
  assert body.byte_len() > 1000, body
  assert "a pedestal as well" in body
  assert "fetch https://letterboxd.com/s/full-text/viewing:810476685/" in request_lines(scenario)?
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

test client_reports_driver_failures_and_keeps_the_archive { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  let fixtures = support.fixtures_of(ctx)?
  support.route_film(scenario, fixtures, "companion-2025")?
  support.add_fault(scenario, "fetch", support.sha("https://letterboxd.com/film/companion-2025/"), {error: "network down"})?
  let list = slug_file(dir, "companion-2025\n")?
  let out = dir / "out"
  let ran = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display()])?
  assert ran.code == 1, ran.out
  assert "The browser failed: network down" in ran.err, ran.err
  assert support.archive_count(out)? == 0
}
