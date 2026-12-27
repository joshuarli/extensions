use support

proc slug_file(dir: Path, text: Str) -> Result[Path, Error] {
  let path = dir / "slugs.txt"
  path.write(text)?
  Ok(path)
}

proc query_rows(path: Path, sql: Str) -> Result[List[List[Any]], Error] {
  let db = sqlite.open(path, mode: .ReadOnly)?
  let rows = db.query(sql)?.rows
  let _ = db.close()
  var out: List[List[Any]] = []
  for row in rows {
    var cells: List[Any] = []
    for cell in row { cells += [cell] }
    out += [cells]
  }
  Ok(out)
}

proc scan_months(root: Path, year: Int) -> Result[List[Int], Error] {
  let rows = query_rows(root / "letterboxd.sqlite", f"SELECT month FROM scans WHERE year = {year} ORDER BY month")?
  var months: List[Int] = []
  for row in rows { months += [row[0].require(Int)?] }
  Ok(months)
}

test month_crawl_saves_films_and_records_the_scan { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  let fixtures = support.fixtures_of(ctx)?
  support.route_year(scenario, 2025)?
  support.route_custom_index(scenario, 2025, 1, ["companion-2025"])?
  support.route_film(scenario, fixtures, "companion-2025")?
  let out = dir / "out"
  let ran = support.run_knobs(ctx, ["films", "--year", "2025", "--month", "1", "--out", out.display(), "--concurrency", "1"], support.env_for(ctx, scenario)?)?
  assert ran.code == 0, ran.err
  assert "Reading https://letterboxd.com/film/companion-2025/" in ran.err, ran.err
  assert "Scanned 2025 release index page 1: 1 new, 0 known, 1 entries" in ran.err, ran.err
  assert ran.out.starts_with("Saved 1 film metadata record(s); archive has 1 at "), ran.out
  assert support.archive_count(out)? == 1
  assert scan_months(out, 2025)? == [1]
  let rows = query_rows(out / "letterboxd.sqlite", "SELECT film_count FROM scans WHERE year = 2025 AND month = 1")?
  assert rows[0][0].require(Int)? == 1
}

test crawl_by_slugs_skips_archived_films_and_rejects_invalid_slugs { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  let fixtures = support.fixtures_of(ctx)?
  support.route_film(scenario, fixtures, "companion-2025")?
  let list = slug_file(dir, "# list\ncompanion-2025\n")?
  let out = dir / "out"
  let first = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display()])?
  assert first.code == 0, first.err
  let second = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display()])?
  assert second.code == 0 and "Skipping already archived" in second.err
  assert support.archive_count(out)? == 1
  let bad = slug_file(dir, "../films/year/2025\n")?
  let invalid = support.run_scenario(ctx, scenario, ["films", "--slugs-file", bad.display(), "--out", out.display()])?
  assert invalid.code == 2, invalid.out
  assert "Invalid film slug \"../films/year/2025\" in slug list." in invalid.err
  assert "Usage:" in invalid.err
}

test batch_flush_and_rotation_budget_persist_completed_films { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  let fixtures = support.fixtures_of(ctx)?
  support.route_film(scenario, fixtures, "companion-2025")?
  support.route_film(scenario, fixtures, "missing-you-2025")?
  let list = slug_file(dir, "companion-2025\nmissing-you-2025\n")?
  let out = dir / "out"
  let batched = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display()], {LETTERBOXD_TEST_BATCH: "1", LETTERBOXD_TEST_ROTATION: "500"})?
  assert batched.code == 0, batched.err
  assert support.archive_count(out)? == 2
  let rotated_root = dir / "rotated"
  let rotated = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", rotated_root.display()], {LETTERBOXD_TEST_BATCH: "500", LETTERBOXD_TEST_ROTATION: "1"})?
  assert rotated.code == 42, rotated.err
  assert "Rotation budget reached; restarting cleanly to bound memory use." in rotated.err
  assert support.archive_count(rotated_root)? == 1
}

test all_crawl_runs_newest_first_and_marks_completed_years { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  let fixtures = support.fixtures_of(ctx)?
  support.route_year(scenario, 2026)?
  support.route_index_page(scenario, fixtures, 2026, 1, null)?
  support.route_year(scenario, 2025)?
  support.route_custom_index(scenario, 2025, 1, ["companion-2025"])?
  support.route_film(scenario, fixtures, "companion-2025")?
  support.route_year(scenario, 2024)?
  support.route_index_page(scenario, fixtures, 2024, 1, null)?
  let out = dir / "out"
  out.mkdir()?
  support.months_scans(out / "letterboxd.sqlite", [2024, 2025, 2026])?
  let ran = support.run_scenario(ctx, scenario, ["films", "--all", "--out", out.display(), "--concurrency", "1"])?
  assert ran.code == 0, ran.err
  let order = ran.err
  assert "Crawling release year 2026" in order, order
  let y2026 = order.find("Crawling release year 2026") ?? 0
  let y2025 = order.find("Crawling release year 2025") ?? 0
  let y2024 = order.find("Crawling release year 2024") ?? 0
  assert y2026 < y2025 and y2025 < y2024, order
  assert !("Crawling release year 2023" in order), order
  assert support.archive_count(out)? == 1
  assert scan_months(out, 2025)? == [0]
  assert query_rows(out / "letterboxd.sqlite", "SELECT count(*) FROM scan_positions")?[0][0].require(Int)? == 0
}

test all_crawl_resumes_from_a_saved_page_and_restarts_when_alignment_changed { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  let fixtures = support.fixtures_of(ctx)?
  support.route_year(scenario, 2025)?
  support.route_custom_index(scenario, 2025, 1, ["companion-2025"])?
  support.route_custom_index(scenario, 2025, 2, ["companion-2025"])?
  support.route_film(scenario, fixtures, "companion-2025")?
  let out = dir / "out"
  out.mkdir()?
  support.months_scans(out / "letterboxd.sqlite", [2025])?
  let db = sqlite.open(out / "letterboxd.sqlite")?
  let _ = db.execute("INSERT INTO scan_positions VALUES (2025, 2, 'https://letterboxd.com/film/other/')")?
  let _ = db.close()?
  let ran = support.run_scenario(ctx, scenario, ["films", "--all", "--out", out.display(), "--concurrency", "1"])?
  assert ran.code == 0, ran.err
  assert "Release index alignment changed since the last scan; restarting page scan from the beginning." in ran.err, ran.err
  assert support.archive_count(out)? == 1
  assert scan_months(out, 2025)? == [0]
  assert query_rows(out / "letterboxd.sqlite", "SELECT count(*) FROM scan_positions")?[0][0].require(Int)? == 0
}

test month_crawl_reports_no_films_or_no_matching_month { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  let fixtures = support.fixtures_of(ctx)?
  support.route_year(scenario, 2025)?
  support.route_custom_index(scenario, 2025, 1, ["missing-you-2025"])?
  support.route_film(scenario, fixtures, "missing-you-2025")?
  let out = dir / "out"
  let no_match = support.run_scenario(ctx, scenario, ["films", "--year", "2025", "--month", "2", "--out", out.display(), "--concurrency", "1"])?
  assert no_match.code == 1, no_match.out
  assert "Letterboxd returned no films with earliest release dates in 2025-02-01." in no_match.err, no_match.err
  let empty_scenario = dir / "empty"
  support.route_year(empty_scenario, 2025)?
  support.route_custom_index(empty_scenario, 2025, 1, [])?
  let empty = support.run_scenario(ctx, empty_scenario, ["films", "--year", "2025", "--month", "1", "--out", (dir / "empty-out").display(), "--concurrency", "1"])?
  assert empty.code == 1, empty.out
  assert "Letterboxd's release-date page returned no films for 2025." in empty.err, empty.err
}

test a_running_archive_lock_refuses_a_second_run { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  let fixtures = support.fixtures_of(ctx)?
  support.route_film(scenario, fixtures, "companion-2025")?
  let list = slug_file(dir, "companion-2025\n")?
  let out = dir / "out"
  out.mkdir()?
  let lock_path = out / "letterboxd.sqlite.lock"
  lock_path.write("")?
  let lock = sqlite.open(lock_path, busy_timeout: 0ms)?
  let _ = lock.begin(.Immediate)?
  let ran = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display()])?
  assert ran.code == 1, ran.out
  assert f"Cannot lock archive at {lock_path.display()}" in ran.err, ran.err
  let _ = lock.close()?
  let after = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display()])?
  assert after.code == 0, after.err
}

test lost_browser_keeps_saved_films_and_resume_finishes { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  let fixtures = support.fixtures_of(ctx)?
  support.route_film(scenario, fixtures, "companion-2025")?
  support.route_film(scenario, fixtures, "missing-you-2025")?
  support.add_film_fault(scenario, "missing-you-2025", "error", "driver closed")?
  let list = slug_file(dir, "companion-2025\nmissing-you-2025\n")?
  let out = dir / "out"
  let failed = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display(), "--concurrency", "1"])?
  assert failed.code == 1, failed.out
  assert "driver closed" in failed.err, failed.err
  assert support.archive_count(out)? == 1
  let _ = (scenario / "films" / f"{support.sha("https://letterboxd.com/film/missing-you-2025/")}.faults").remove()
  let resumed = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display(), "--concurrency", "1"])?
  assert resumed.code == 0, resumed.err
  assert support.archive_count(out)? == 2
}

proc signal_scenario(dir: Path, fixtures: Path) -> Result[Unit, Error] {
  let scenario = dir / "scenario"
  support.route_film(scenario, fixtures, "companion-2025")?
  support.route_film(scenario, fixtures, "missing-you-2025")?
  support.hang_film(scenario, "missing-you-2025")?
  Ok(())
}

test stop_signals_int_term_hup_quit_flush_and_resume { |ctx|
  let fixtures = support.fixtures_of(ctx)?
  let cases = [["INT", "130"], ["TERM", "143"], ["HUP", "129"], ["QUIT", "131"]]
  for entry in cases {
    let signal = entry[0]
    let expected = entry[1]
    let dir = test.temp_dir(ctx)?
    signal_scenario(dir, fixtures)?
    let scenario = dir / "scenario"
    let list = slug_file(dir, "companion-2025\nmissing-you-2025\n")?
    let out = dir / "out"
    let script = r"""xsh=$1
knobs=$2
shift 2
scenario=$LETTERBOXD_TEST_SCENARIO
"$xsh" "$knobs" -- "$@" > "$scenario/stdout" 2> "$scenario/stderr" &
pid=$!
i=0
while [ "$i" -lt 100 ]; do
  if grep -q "Reading https://letterboxd.com/film/missing-you-2025/" "$scenario/stderr" 2>/dev/null; then break; fi
  sleep 0.1
  i=$((i+1))
done
sleep 0.1
kill -SIGNAL "$pid"
wait "$pid"
printf 'exit=%s\n' "$?"
cat "$scenario/stdout"
cat "$scenario/stderr" >&2
"""
    let ran = support.run_signal(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display(), "--concurrency", "1"], script.replace("SIGNAL", with: signal))?
    assert ran.code == 0, ran.err
    assert f"exit={expected}" in ran.out, ran.out
    assert "Stopping after the current film. Saved metadata is kept; re-running resumes. Another stop signal forces exit." in ran.err, ran.err
    assert "Interrupted. Saved data is kept; re-running resumes." in ran.err, ran.err
    assert support.archive_count(out)? == 1, signal
    let _ = (scenario / "films" / f"{support.sha("https://letterboxd.com/film/missing-you-2025/")}.faults").remove()
    let resumed = support.run_scenario(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display(), "--concurrency", "1"])?
    assert resumed.code == 0, resumed.err
    assert support.archive_count(out)? == 2
  }
}

test second_stop_signal_forces_exit_by_the_original_signal { |ctx|
  let dir = test.temp_dir(ctx)?
  let fixtures = support.fixtures_of(ctx)?
  signal_scenario(dir, fixtures)?
  let scenario = dir / "scenario"
  let list = slug_file(dir, "companion-2025\nmissing-you-2025\n")?
  let out = dir / "out"
  let script = r"""xsh=$1
knobs=$2
shift 2
scenario=$LETTERBOXD_TEST_SCENARIO
"$xsh" "$knobs" -- "$@" > "$scenario/stdout" 2> "$scenario/stderr" &
pid=$!
i=0
while [ "$i" -lt 100 ]; do
  if grep -q "Reading https://letterboxd.com/film/missing-you-2025/" "$scenario/stderr" 2>/dev/null; then break; fi
  sleep 0.1
  i=$((i+1))
done
sleep 0.1
kill -INT "$pid"
sleep 0.05
kill -HUP "$pid"
wait "$pid"
printf 'exit=%s\n' "$?"
cat "$scenario/stdout"
cat "$scenario/stderr" >&2
"""
  let ran = support.run_signal(ctx, scenario, ["films", "--slugs-file", list.display(), "--out", out.display(), "--concurrency", "1"], script)?
  assert ran.code == 0, ran.err
  assert "exit=130" in ran.out, ran.out
  assert "Stopping after the current film." in ran.err, ran.err
  assert !("Interrupted. Saved data is kept; re-running resumes." in ran.err), ran.err
}

test one_failed_index_page_does_not_discard_a_successful_page { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  let fixtures = support.fixtures_of(ctx)?
  support.route_year(scenario, 2025)?
  support.route_index_page(scenario, fixtures, 2025, 1, null)?
  support.fault_index_error(scenario, 2025, 1, "Letterboxd returned HTTP 500 for page 1")?
  support.route_custom_index(scenario, 2025, 2, ["companion-2025"])?
  support.route_film(scenario, fixtures, "companion-2025")?
  let out = dir / "out"
  let ran = support.run_scenario(ctx, scenario, ["films", "--year", "2025", "--month", "1", "--out", out.display(), "--concurrency", "2"])?
  assert ran.code == 1, ran.out
  assert "Letterboxd returned HTTP 500 for page 1" in ran.err, ran.err
  assert support.archive_count(out)? == 1
}
