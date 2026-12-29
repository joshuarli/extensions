use support
use supervision

proc run_op(ctx: TestContext, name: Str, words: List[Str]) -> Result[support.Ran, Error] {
  support.run_script(ctx, (support.home_of(ctx)?) / "ops" / name, words)
}

test sqlite_backup_copies_a_live_wal_database_atomically { |ctx|
  let dir = test.temp_dir(ctx)?
  let source = dir / "live.sqlite"
  let destination = dir / "backup.sqlite"
  let db = sqlite.open(source)?
  let _ = db.query("PRAGMA journal_mode = WAL")?
  let _ = db.execute("CREATE TABLE films (id INTEGER PRIMARY KEY, title TEXT)")?
  let _ = db.execute("INSERT INTO films VALUES (1, 'Example')")?
  let backup = run_op(ctx, "sqlite-backup.xsh", [source.display(), destination.display()])?
  assert backup.code == 0, backup.err
  assert destination.exists()? and !(dir / "backup.sqlite-new").exists()?
  let copied = sqlite.open(destination, mode: .ReadOnly)?
  let rows = copied.query("SELECT count(*) FROM films")?.rows
  let _ = copied.close()?
  assert rows[0][0].require(Int)? == 1
  destination.write("old")?
  let overwritten = run_op(ctx, "sqlite-backup.xsh", [source.display(), destination.display()])?
  assert overwritten.code == 0, overwritten.err
  let again = sqlite.open(destination, mode: .ReadOnly)?
  let count_rows = again.query("SELECT count(*) FROM films")?.rows
  let _ = again.close()?
  assert count_rows[0][0].require(Int)? == 1
  let _ = db.close()?
  destination.write("keep me")?
  let failed = run_op(ctx, "sqlite-backup.xsh", [(dir / "missing.sqlite").display(), destination.display()])?
  assert failed.code == 1, failed.out
  assert failed.err.byte_len() > 0
  assert destination.read_text()? == "keep me"
  assert !(dir / "backup.sqlite-new").exists()?
}

test film_count_prints_the_count_or_minus_one { |ctx|
  let dir = test.temp_dir(ctx)?
  let database_path = dir / "archive.sqlite"
  let db = sqlite.open(database_path)?
  let _ = db.execute("CREATE TABLE films (id INTEGER PRIMARY KEY)")?
  let _ = db.execute("INSERT INTO films VALUES (1), (2)")?
  let _ = db.close()?
  let counted = run_op(ctx, "film-count.xsh", [database_path.display()])?
  assert counted.code == 0 and counted.out == "2\n", counted.out
  let missing = run_op(ctx, "film-count.xsh", [(dir / "missing.sqlite").display()])?
  assert missing.code == 0 and missing.out == "-1\n", missing.out
  let other_path = dir / "other.sqlite"
  let other = sqlite.open(other_path)?
  let _ = other.execute("CREATE TABLE other (id INTEGER)")?
  let _ = other.close()?
  let wrong = run_op(ctx, "film-count.xsh", [other_path.display()])?
  assert wrong.code == 0 and wrong.out == "-1\n", wrong.out
}

test validate_sqlite_reports_valid_snapshots_and_bad_files { |ctx|
  let dir = test.temp_dir(ctx)?
  let database_path = dir / "archive.sqlite"
  let db = sqlite.open(database_path)?
  let _ = db.execute("CREATE TABLE films (id INTEGER PRIMARY KEY)")?
  let _ = db.execute("INSERT INTO films VALUES (1), (2), (3)")?
  let _ = db.close()?
  let valid = run_op(ctx, "validate-sqlite.xsh", [database_path.display()])?
  assert valid.code == 0 and valid.out == "3\n", valid.out
  let missing = run_op(ctx, "validate-sqlite.xsh", [(dir / "missing.sqlite").display()])?
  assert missing.code == 1 and "file is missing or empty" in missing.err, missing.err
  let empty = dir / "empty.sqlite"
  empty.write("")?
  let empty_run = run_op(ctx, "validate-sqlite.xsh", [empty.display()])?
  assert empty_run.code == 1 and "file is missing or empty" in empty_run.err, empty_run.err
  let other_path = dir / "other.sqlite"
  let other = sqlite.open(other_path)?
  let _ = other.execute("CREATE TABLE other (id INTEGER)")?
  let _ = other.close()?
  let wrong = run_op(ctx, "validate-sqlite.xsh", [other_path.display()])?
  assert wrong.code == 1 and "snapshot is missing the films table" in wrong.err, wrong.err
}

test json_field_reads_dotted_fields_and_fails_silently { |ctx|
  let dir = test.temp_dir(ctx)?
  let file = dir / "document.json"
  file.write("{\"result\":{\"id\":\"abc\",\"n\":3,\"flag\":true},\"none\":null,\"ratio\":1.5}\n")?
  let text = run_op(ctx, "json-field.xsh", [file.display(), "result.id"])?
  assert text.code == 0 and text.out == "abc\n", text.out
  let number = run_op(ctx, "json-field.xsh", [file.display(), "result.n"])?
  assert number.code == 0 and number.out == "3\n", number.out
  let flag = run_op(ctx, "json-field.xsh", [file.display(), "result.flag"])?
  assert flag.code == 0 and flag.out == "True\n", flag.out
  let ratio = run_op(ctx, "json-field.xsh", [file.display(), "ratio"])?
  assert ratio.code == 0 and ratio.out == "1.5\n", ratio.out
  let null_value = run_op(ctx, "json-field.xsh", [file.display(), "none"])?
  assert null_value.code == 0 and null_value.out == "None\n", null_value.out
  let missing = run_op(ctx, "json-field.xsh", [file.display(), "result.missing"])?
  assert missing.code == 1 and missing.out == "" and missing.err == ""
  let bad = dir / "bad.json"
  bad.write("not-json")?
  let invalid = run_op(ctx, "json-field.xsh", [bad.display(), "result.id"])?
  assert invalid.code == 1 and invalid.out == "" and invalid.err == ""
}

test write_manifest_writes_sorted_indent_two_json { |ctx|
  let dir = test.temp_dir(ctx)?
  let manifest = dir / "manifest.json"
  let written = run_op(ctx, "write-manifest.xsh", [manifest.display(), "20260101T000000Z", "letterboxd.sqlite", "abc123", "2048", "12", "def456"])?
  assert written.code == 0, written.err
  let expected = "{\n  \"archive_sha256\": \"def456\",\n  \"films\": 12,\n  \"generation\": \"20260101T000000Z\",\n  \"payload\": \"letterboxd.sqlite\",\n  \"published_at\": \"20260101T000000Z\",\n  \"sha256\": \"abc123\",\n  \"size\": 2048\n}\n"
  assert manifest.read_text()? == expected, manifest.read_text()?
  let parsed = json.read(manifest)?
  assert json.get(parsed, ["films"], null) == 12
  assert json.get(parsed, ["sha256"], null) == "abc123"
}

test ops_launchers_only_bootstrap_xsh { |ctx|
  let ops = (support.home_of(ctx)?) / "ops"
  for name in ["supervised-crawl", "crawl-watchdog", "drive-snapshot"] {
    let path = ops / f"{name}.sh"
    let got = process.capture(process.command_argv("sh", ["sh", "-n", path.display()]))?
    assert got.status.ok, got.stderr.decode_lossy()
    let script = path.read_text()?
    assert script.lines().len() == 4
    assert f"/{name}.xsh" in script and "/xsh/run" in script
    assert !("python" in script) and !("node " in script)
    assert (ops / f"{name}.xsh").is_file()?
  }
}

test supervisor_rotation_and_crash_budget { |ctx|
  let root = test.temp_dir(ctx)?
  let home = support.home_of(ctx)?
  let ops = root / "letterboxd/ops"
  ops.mkdir(parents: true)?
  for name in ["supervised-crawl.xsh", "supervision.xsh"] {
    (home / "ops" / name).copy(to: ops / name)?
  }
  (home.parent() / "scripts/interruption.xsh").copy(to: ops / "interruption.xsh")?
  (root / "xsh").mkdir()?
  let fake = root / "xsh/run"
  fake.write("#!/bin/sh\nset -eu\nshift\ntest \"$*\" = 'films --all --rate 30'\necho progress >&2\nif [ ! -e rotated ]; then touch rotated; exit 42; fi\nexit 0\n")?
  fake.chmod(0o755)?
  let command = ops / "supervised-crawl.xsh"
  let run_ = support.run_script(ctx, command, [], {DL_ROOT: root.display()})?
  assert run_.code == 0, run_.err
  let logs = root / ".work/tmp"
  let log = logs / "letterboxd-all-supervisor.log"
  assert (logs / "letterboxd-all-crawl.err").read_text()? == "progress\nprogress\n"
  let status = supervision.recent(log, time.now())?
  assert status.last == supervision.Completed and status.failures == 0
  assert "rotation restart" in log.read_text()?
  let lease = logs / "letterboxd-all-supervisor.lock"
  assert !supervision.running(lease)?
  let held = fs.lock(lease)?
  let blocked = support.run_script(ctx, command, [], {DL_ROOT: root.display()})?
  fs.unlock(held)
  assert blocked.code != 0
  fake.write("#!/bin/sh\nexit 3\n")?
  fake.chmod(0o755)?
  log.write("2001-01-01T00:00:00Z failed(1)\n")?
  supervision.event(log, "failed(1)")
  supervision.event(log, "failed(2)")
  let crashed = support.run_script(ctx, command, [], {DL_ROOT: root.display()})?
  assert crashed.code == 1, crashed.err
  let failures = supervision.recent(log, time.now())?
  assert failures.failures == 3 and failures.last == supervision.CrashLoop
  assert supervision.stalls(1, 1, 2) == 3
  assert supervision.stalls(1, 2, 2) == 0
  assert supervision.budget(100) == 268435656
}
