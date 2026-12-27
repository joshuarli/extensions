use archive_db
use compact
use control
use failures
use fsutil
use job
use model
use support

proc seed_state(root: Path, kind: Str, key: Str, posts: List[model.Post]) -> Result[Path, Error] {
  let state = model.empty_collection(kind, key)
  let state_line = model.encode_collection(state)
  var record_lines: List[Str] = []
  for post in posts { record_lines += [json.encode(post)? + "\n"] }
  support.seed_collection(root, kind, key, [state_line], record_lines)
}

proc query_int(db: SqliteDb, sql: Str) -> Result[Int, Error] {
  db.query(sql)?.rows[0][0].require(Int)?
}

proc make_run(stopped: Bool, pace: Int) -> Result[control.Run, Error] {
  let log = sqlite.memory()?
  let _ = log.execute("CREATE TABLE entries (text TEXT, at TEXT)")?
  let _ = log.execute("CREATE TABLE stopped (signal TEXT)")?
  let _ = log.execute("CREATE TABLE screen (line TEXT, at INTEGER, last_at INTEGER)")?
  let _ = log.execute("INSERT INTO screen VALUES ('', 0, 0)")?
  if stopped { let _ = log.execute("INSERT INTO stopped VALUES ('INT')")? }
  control.Run(log: log, started: time.now(), pace: pace, tty: false)
}

proc node_script(ctx: TestContext, script: Str) -> Result[Str, Error] {
  let compiled = script.replace("__REPO__", with: support.repo(ctx)?.display())
  let got = process.capture(process.command_argv("node", ["node", "--input-type=module", "-e", compiled], timeout: 30s))?
  assert got.status.ok, got.stderr.decode_lossy()
  got.stdout.decode_lossy()
}

test archive_opens_typescript_v1_and_v2_archives { |ctx|
  let dir = test.temp_dir(ctx)?
  let v1 = dir / "v1"
  let post: model.Post = {shortcode: "ts1", username: "alice", postType: "image", caption: "from ts", media: [{url: "https://cdn/v.jpg", kind: "image", width: 2, height: 2}]}
  let _ = seed_state(v1, "profile", "alice", [post])?
  let imported = support.run_ts(ctx, ["info", "--out", v1.display()])?
  assert imported.code == 0, imported.err
  let before = (v1 / "archive.db").read_bytes()?
  let info = support.run_main(ctx, ["info", "--out", v1.display()])?
  assert info.code == 0 and info.out == imported.out, info.out + info.err
  assert (v1 / "archive.db").read_bytes()? == before
  let ts_build = support.run_ts(ctx, ["build", "--out", v1.display()])?
  assert ts_build.code == 0, ts_build.err
  let rendered_paths = [v1 / "index.html", v1 / "site.css", v1 / "README.md", v1 / "@alice/alice.html", v1 / "@alice/data/alice.json"]
  var rendered_before: List[Bytes] = []
  for rendered in rendered_paths { rendered_before += [rendered.read_bytes()?] }
  let build = support.run_main(ctx, ["build", "--out", v1.display()])?
  assert build.code == 0, build.err
  for index in range(rendered_paths.len()) {
    assert rendered_paths[index].read_bytes()? == rendered_before[index], rendered_paths[index].display()
  }
  assert (v1 / "archive.db").read_bytes()? == before
  assert "from ts" in (v1 / "@alice/alice.html").read_text()?
  let v2 = dir / "v2"
  v2.mkdir()?
  let created = node_script(ctx, """
import fs from "node:fs";
import { ArchiveDb } from "__REPO__/instagram-archive-cli/src/archive-db.ts";
import { emptyCollection } from "__REPO__/instagram-archive-core/src/index.ts";
const out = "__OUT__";
fs.mkdirSync(out, { recursive: true });
const db = new ArchiveDb(out + "/archive.db");
try {
  db.commitScan(emptyCollection("profile", "alice"), [{shortcode: "v2a", username: "alice", postType: "image", caption: "owned by ts", media: [{url: "https://cdn/v.jpg", kind: "image", width: 2, height: 2}]}], "2026-11-25T00:00:00Z");
  db.bindAccount("owner-A");
} finally { db.close(); }
process.stdout.write("ok");
""".replace("__OUT__", with: v2.display()))?
  assert created.trim() == "ok"
  let info2 = support.run_main(ctx, ["info", "--out", v2.display()])?
  assert info2.code == 0 and info2.out == "1 collection(s), 1 post(s)\n  @alice: 1\n", info2.out + info2.err
  let ts_build2 = support.run_ts(ctx, ["build", "--out", v2.display()])?
  assert ts_build2.code == 0, ts_build2.err
  let rendered2 = [v2 / "index.html", v2 / "site.css", v2 / "README.md", v2 / "@alice/alice.html", v2 / "@alice/data/alice.json"]
  var rendered2_before: List[Bytes] = []
  for rendered in rendered2 { rendered2_before += [rendered.read_bytes()?] }
  let build2 = support.run_main(ctx, ["build", "--out", v2.display()])?
  assert build2.code == 0, build2.err
  for index in range(rendered2.len()) {
    assert rendered2[index].read_bytes()? == rendered2_before[index], rendered2[index].display()
  }
  assert "owned by ts" in (v2 / "@alice/alice.html").read_text()?
  let db = sqlite.open(v2 / "archive.db", mode: .ReadOnly, busy_timeout: 0ms)?
  assert query_int(db, "PRAGMA user_version")? == 2
  let id = db.query("SELECT account_id FROM archive_identity")?.rows[0][0].require(Str)?
  assert id == "owner-A"
  let _ = db.close()
}

test schema_versions_binding_and_rollbacks { |ctx|
  let dir = test.temp_dir(ctx)?
  let root = dir / "root"
  root.mkdir()?
  let db = archive_db.open_db(root)?
  assert query_int(db, "PRAGMA application_id")? == 1145850183
  assert query_int(db, "PRAGMA user_version")? == 1
  archive_db.bind_account(db, "owner-A")?
  assert query_int(db, "PRAGMA user_version")? == 2
  archive_db.bind_account(db, "owner-A")?
  match try { archive_db.bind_account(db, "owner-B")? } {
    Err(e) => assert "changed before binding" in e.message, e.message
    Ok(_) => fail "expected binding conflict"
  }
  let first: model.Post = {shortcode: "first", username: "alice", postType: "image", caption: "original", media: []}
  archive_db.commit_scan(db, "alice", "profile", null, false, [first], "2026-11-25T00:00:00Z")?
  let _ = db.execute("CREATE TRIG" + "GER reject_post BEFORE INSERT ON posts WHEN NEW.shortcode = 'third' BEGIN SELECT RAISE(ABORT, 'rejected post'); END")?
  let _ = db.execute("CREATE TRIG" + "GER reject_completion BEFORE UPDATE ON membership WHEN NEW.complete = 1 BEGIN SELECT RAISE(ABORT, 'rejected completion'); END")?
  let second: model.Post = {shortcode: "second", username: "alice", postType: "image", caption: "original", media: []}
  let third: model.Post = {shortcode: "third", username: "alice", postType: "image", caption: "original", media: []}
  match try { archive_db.commit_scan(db, "alice", "profile", "next", false, [second, third], "2026-11-25T00:00:00Z")? } {
    Err(e) => assert "rejected post" in e.message, e.message
    Ok(_) => fail "expected rollback"
  }
  let checkpoint = archive_db.collection(db, "alice")?
  assert model.as_text(json.get(checkpoint ?? {}, ["cursor"], null)) == null
  let members = db.query("SELECT shortcode FROM membership")?.rows
  assert members.len() == 1 and members[0][0].require(Str)? == "first"
  match try { archive_db.save_post(db, "alice", {...first, caption: "changed"}, true)? } {
    Err(e) => assert "rejected completion" in e.message, e.message
    Ok(_) => fail "expected completion rollback"
  }
  assert model.as_text(json.get(archive_db.posts(db, "alice")?[0], ["caption"], null)) == "original"
  let _ = db.execute("DROP TRIG" + "GER reject_completion")?
  archive_db.save_post(db, "alice", {...first, caption: "changed"}, true)?
  assert model.as_text(json.get(archive_db.posts(db, "alice")?[0], ["caption"], null)) == "changed"
  let member_complete = db.query("SELECT complete FROM membership")?.rows[0][0].require(Int)?
  assert member_complete == 1
  let _ = archive_db.close_db(db)?
  let rawdb = sqlite.open(root / "archive.db")?
  let _ = rawdb.execute("DELETE FROM archive_identity")?
  let _ = rawdb.close()
  match try { archive_db.open_db(root)? } {
    Err(e) => assert "Invalid Instagram archive account identity" in e.message, e.message
    Ok(_) => fail "expected identity failure"
  }
  let other = dir / "other"
  other.mkdir()?
  let raw = sqlite.open(other / "archive.db")?
  let _ = raw.execute("CREATE TABLE alien (x INTEGER)")?
  let _ = raw.close()
  match try { archive_db.open_db(other)? } {
    Err(e) => assert "Unrecognized Instagram archive.db format" in e.message, e.message
    Ok(_) => fail "expected unrecognized format"
  }
}

test lock_blocks_competing_commands_and_releases { |ctx|
  let dir = test.temp_dir(ctx)?
  let root = dir / "archive"
  let lock = archive_db.lock_archive(root)?
  let locked = support.run_main(ctx, ["info", "--out", root.display()])?
  assert locked.code == 1 and "Cannot lock the Instagram archive" in locked.err, locked.err
  let _ = archive_db.unlock_archive(lock)?
  let unlocked = support.run_main(ctx, ["info", "--out", root.display()])?
  assert unlocked.code == 0, unlocked.err
  let meta = fs.stat(root / ".archive-lock")?
  assert meta.mode == 0o100600
}

test legacy_import_detects_conflicts_and_skips_other_entries { |ctx|
  let dir = test.temp_dir(ctx)?
  let root = dir / "archive"
  let first: model.Post = {shortcode: "dup", username: "alice", postType: "image", caption: "one", media: []}
  let _ = seed_state(root, "profile", "alice", [first, first])?
  (root / "@incomplete").mkdir()?
  fsutil.write_atomic_text(root / "index.html", "")?
  let info = support.run_main(ctx, ["info", "--out", root.display()])?
  assert info.code == 0 and info.out == "1 collection(s), 1 post(s)\n  @alice: 1\n", info.out + info.err
  let conflict = dir / "conflict"
  let state = model.encode_collection(model.empty_collection("profile", "alice"))
  let second: model.Post = {...first, caption: "two"}
  let _ = support.seed_collection(conflict, "profile", "alice", [state], [json.encode(first)? + "\n", json.encode(second)? + "\n"])?
  let refused = support.run_main(ctx, ["info", "--out", conflict.display()])?
  assert refused.code == 1 and "Conflicting legacy records for dup" in refused.err, refused.err
  let missing_state = dir / "missing-state"
  let _ = support.seed_collection(missing_state, "profile", "alice", [], [json.encode(first)? + "\n"])?
  let refused2 = support.run_main(ctx, ["info", "--out", missing_state.display()])?
  assert refused2.code == 1 and "Invalid or missing collection state" in refused2.err, refused2.err
}

test parked_job_marker_and_resume_gate { |ctx|
  let dir = test.temp_dir(ctx)?
  let root = dir / "archive"
  root.mkdir()?
  fsutil.write_atomic_text(root / "job.json.part", "foreign staging")?
  job.park_job(root, "rate_limit", "fixture next café", "profile.posts", "alice", "abc", "2026-01-01T00:00:00.000Z")?
  let expected = "{\n  \"reason\": \"rate_limit\",\n  \"message\": \"fixture next café\",\n  \"operation\": \"profile.posts\",\n  \"collection\": \"alice\",\n  \"lastCompleted\": \"abc\",\n  \"parkedAt\": \"2026-01-01T00:00:00.000Z\"\n}\n"
  assert (root / "job.json").read_text()? == expected
  assert (root / "job.json.part").read_text()? == "foreign staging"
  let meta = fs.stat(root / "job.json")?
  assert meta.mode == 0o100600
  let read = job.read_job(root)?
  if read == null { fail "expected parked job" }
  let found_job = read?
  assert found_job.last_completed == "abc" and found_job.reason == "rate_limit"
  match try { job.assert_runnable(root, false)? } {
    Err(e) => assert "--resume" in e.message, e.message
    Ok(_) => fail "expected parked job refusal"
  }
  assert job.assert_runnable(root, true) is Ok(_)
  let blocked = support.run_main(ctx, ["build", "--out", root.display()])?
  assert blocked.code == 1 and blocked.out == "" and "No work was started. Pass --resume" in blocked.err, blocked.err
  let resumed = support.run_main(ctx, ["build", "--out", root.display(), "--resume"])?
  assert resumed.code == 0 and ("Built 0 collections" in resumed.out), resumed.err
  assert (root / "job.json").exists()?
  job.clear_job(root)?
  assert !(root / "job.json").exists()?
  fsutil.write_atomic_text(root / "job.json", "[")?
  match try { job.read_job(root)? } {
    Err(e) => assert "unreadable" in e.message, e.message
    Ok(_) => fail "expected unreadable job"
  }
}

test compact_hard_links_duplicates_and_resumes { |ctx|
  let dir = test.temp_dir(ctx)?
  let root = dir / "archive"
  let _ = seed_state(root, "profile", "alice", [])?
  let _ = seed_state(root, "saved", "bob-saved", [])?
  let alice = root / "@alice/media"
  let bob = root / "@bob-saved/media"
  alice.mkdir()?
  bob.mkdir()?
  fsutil.write_atomic_text(alice / "a.jpg", "photo")?
  fsutil.write_atomic_text(bob / "b.jpg", "photo")?
  fsutil.write_atomic_text(bob / "other.jpg", "other")?
  let first = support.run_main(ctx, ["compact", "--out", root.display()])?
  assert first.code == 0, first.err
  assert first.out == "Compacted 1 duplicate media files (5 bytes)\n", first.out
  let a = fs.stat(alice / "a.jpg")?
  let b = fs.stat(bob / "b.jpg")?
  let c = fs.stat(bob / "other.jpg")?
  assert a.ino == b.ino and a.ino != c.ino
  assert (bob / "other.jpg").read_text()? == "other"
  (alice / "a.jpg").remove()?
  assert (bob / "b.jpg").read_text()? == "photo"
  let second = support.run_main(ctx, ["compact", "--out", root.display()])?
  assert second.code == 0 and second.out == "Compacted 0 duplicate media files (0 bytes)\n", second.out
  let captured = dir / "captured"
  let _ = seed_state(captured, "profile", "alice", [])?
  let table = sqlite.open(captured / "archive.db")?
  let _ = table.close()
  let db = archive_db.open_db(captured)?
  let folder = captured / "@alice/media"
  folder.mkdir()?
  fsutil.write_atomic_text(folder / "x.jpg", "same")?
  fsutil.write_atomic_text(folder / "y.jpg", "same")?
  let stopped = make_run(true, 0)?
  match try { compact.compact_media(db, captured, "media", stopped)? } {
    Err(e) => assert e.message == "Stopped by user.", e.message
    Ok(_) => fail "expected stopped compact"
  }
  let resumed = support.run_main(ctx, ["compact", "--out", captured.display()])?
  assert resumed.code == 0 and resumed.out == "Compacted 1 duplicate media files (4 bytes)\n", resumed.out
  let _ = archive_db.close_db(db)?
  let outside = dir / "outside.jpg"
  fsutil.write_atomic_text(outside, "outside")?
  let check_db = archive_db.open_db(captured)?
  let store = compact.open_store(captured)?
  let _ = unix.signal_setup(["INT"])?
  let normal = make_run(false, 0)?
  match try { compact.deduplicate(store, check_db, outside, normal)? } {
    Err(e) => assert "Media path is outside the Instagram archive" in e.message, e.message
    Ok(_) => fail "expected outside refusal"
  }
  let _ = archive_db.close_db(check_db)?
}

test compact_uses_custom_media_dir_and_resumes_from_indexed_files { |ctx|
  let dir = test.temp_dir(ctx)?
  let root = dir / "archive"
  let _ = seed_state(root, "profile", "alice", [])?
  let folder = root / "@alice/media"
  folder.mkdir()?
  fsutil.write_atomic_text(folder / "x.jpg", "same")?
  fsutil.write_atomic_text(folder / "y.jpg", "same")?
  let db = archive_db.open_db(root)?
  let meta = fs.stat(folder / "x.jpg")?
  let fingerprint = f"{meta.dev}:{meta.ino}:{meta.size}:{meta.mtime_ns}:{meta.mode}:{meta.uid}:{meta.gid}"
  let digest = hash.digest_file(folder / "x.jpg", "sha256")?.hex()
  archive_db.index_media(db, "@alice/media/x.jpg", digest, fingerprint)?
  let _ = archive_db.close_db(db)?
  let resumed = support.run_main(ctx, ["compact", "--out", root.display()])?
  assert resumed.code == 0 and resumed.out == "Compacted 1 duplicate media files (4 bytes)\n", resumed.out + resumed.err
  assert fs.stat(folder / "x.jpg")?.ino == fs.stat(folder / "y.jpg")?.ino
  let custom = dir / "custom"
  let _ = seed_state(custom, "saved", "carol-saved", [])?
  let custom_folder = custom / "@carol-saved/assets/my media"
  custom_folder.mkdir()?
  fsutil.write_atomic_text(custom_folder / "one.jpg", "photo")?
  fsutil.write_atomic_text(custom_folder / "two.jpg", "photo")?
  let compacted = support.run_main(ctx, ["compact", "--out", custom.display(), "--media-dir", "assets/my media"])?
  assert compacted.code == 0 and compacted.out == "Compacted 1 duplicate media files (5 bytes)\n", compacted.out + compacted.err
  assert fs.stat(custom_folder / "one.jpg")?.ino == fs.stat(custom_folder / "two.jpg")?.ino
  let custom_db = sqlite.open(custom / "archive.db")?
  let paths = custom_db.query("SELECT path FROM media_files ORDER BY path")?.rows
  assert paths.len() == 2 and paths[0][0].require(Str)? == "@carol-saved/assets/my media/one.jpg"
  let _ = custom_db.close()
}

test atomic_writes_preserve_foreign_staging_and_modes { |ctx|
  let dir = test.temp_dir(ctx)?
  let target = dir / "occupied"
  target.mkdir()?
  fsutil.write_atomic_text(target / "keep", "directory contents")?
  fsutil.write_atomic_text(dir / "occupied.part", "foreign staging")?
  assert try { fsutil.write_atomic_text(target, "replacement")? } is Err(_)
  assert (target / "keep").read_text()? == "directory contents"
  assert (dir / "occupied.part").read_text()? == "foreign staging"
  let file = dir / "media" / "photo.jpg"
  let data = bytes.from_ints([99, 0, 255, 224, 1, 88])?
  fsutil.write_atomic_bytes(file, data)?
  let meta = fs.stat(file)?
  assert meta.mode == 0o100600
  fsutil.write_atomic_text(dir / "media/photo.jpg.part", "foreign")?
  fsutil.write_atomic_bytes(file, data)?
  assert (file).read_bytes()? == data
  assert (dir / "media/photo.jpg.part").read_text()? == "foreign"
}

test identity_inspection_refuses_nonregular_db_and_names_history { |ctx|
  let dir = test.temp_dir(ctx)?
  let target = dir / "other.db"
  fsutil.write_atomic_text(target, "not sqlite")?
  for marker in ["symlink", "dangling", "directory"] {
    let root = dir / ("root-" + marker)
    root.mkdir()?
    let leaf = root / "archive.db"
    if marker == "symlink" { fs.symlink(target, leaf)? } else if marker == "dangling" { fs.symlink(dir / "absent.db", leaf)? } else { leaf.mkdir()? }
    match try { archive_db.inspect_identity(root)? } {
      Err(e) => assert "must be a regular file" in e.message, e.message
      Ok(_) => fail marker
    }
    let marker_result = root / "ok"
    fsutil.write_atomic_text(marker_result, "x")?
  }
  for name in ["@alice", "ig-legacy", "collections"] {
    let root = dir / ("hist-" + name)
    root.mkdir()?
    (root / name).mkdir()?
    let found = archive_db.inspect_identity(root)?
    assert json.get(found, ["historical"], false) == true, name
  }
  let job_root = dir / "hist-job"
  job_root.mkdir()?
  fsutil.write_atomic_text(job_root / "job.json", "{}")?
  assert json.get(archive_db.inspect_identity(job_root)?, ["historical"], false) == true
}
