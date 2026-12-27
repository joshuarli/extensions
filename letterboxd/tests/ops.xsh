use support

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

test ops_shell_scripts_are_posix_sh_without_python { |ctx|
  let ops = (support.home_of(ctx)?) / "ops"
  let watchdog = (ops / "crawl-watchdog.sh").read_text()?
  assert "film-count.xsh" in watchdog and "sqlite-backup.xsh" in watchdog
  assert !("python" in watchdog)
  assert !("sqlite-backup.py" in watchdog)
  let supervised = (ops / "supervised-crawl.sh").read_text()?
  assert "letterboxd/letterboxd" in supervised and !("node " in supervised) and !("cli.ts" in supervised)
  let drive = (ops / "drive-snapshot.sh").read_text()?
  assert "json-field.xsh" in drive and "validate-sqlite.xsh" in drive and "write-manifest.xsh" in drive
  assert !("python" in drive)
  for name in ["supervised-crawl.sh", "crawl-watchdog.sh", "drive-snapshot.sh"] {
    let path = ops / name
    let got = process.capture(process.command_argv("sh", ["sh", "-n", path.display()]))?
    assert got.status.ok, got.stderr.decode_lossy()
  }
}
