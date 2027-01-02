# Runs the whole command against saved X responses served by fixtures/driver.xsh.

type Ran = {code: Int, err: Str}
type Bench = {dir: Path, home: Path, xsh: Path, scenario: Path, out: Path}

# Port 9 refuses connections, so only a test that names its own media host downloads anything.
proc bench(ctx: TestContext, media = "http://127.0.0.1:9") -> Result[Bench, Error] {
  let dir = test.temp_dir(ctx)?
  let home = path.absolute(ctx.file)?.parent().parent()
  let scenario = dir / "scenario"
  let source = home.parent() / "x-archive-core/test/fixtures/profile-feeds"
  for file in fs.walk(source)? {
    continue if file.kind != "file"
    let target = scenario / file.path.relative_to(source)?
    target.parent().mkdir()
    target.write(file.path.read_text()?.replace("https://pbs.twimg.com/media", with: media).replace("https://video.twimg.com", with: media))
  }
  let xsh = home.parent() / "xsh/run"
  let driver = dir / "driver"
  driver.write(f"#!/bin/sh\nexec '{xsh}' '{home}/fixtures/driver.xsh' \"$@\"\n", mode: 0o755)
  Bench(dir:, home:, xsh:, scenario:, out: dir / "out")
}

pure command(b: Bench, words: List[Str], script = "fast") -> Command {
  let env = {XSH_MODULE_PATH: b.home.display(), X_ARCHIVE_SHADOWDRIVER: (b.dir / "driver").display()}
  let argv = [b.xsh.display(), (b.home / f"fixtures/{script}.xsh").display(), @words, "--out", b.out.display(), "--offline"]
  process.command_argv(b.xsh, argv, env:)
}

proc go(b: Bench, words: List[Str]) -> Result[Ran, Error] {
  let got = process.capture(command(b, words))?
  Ran(got.status.exit_code() ?? 255, got.stderr.decode_lossy())
}

proc save(b: Bench, words: List[Str] = []) -> Result[Ran, Error] { go(b, ["ada", "--cdp-url", b.scenario.display(), @words]) }

# One line per request, in order: what X answers instead of the saved body.
proc fault(b: Bench, key: Str, lines: List[Str]) { (b.scenario / f"{key}.faults").write(lines.join("\n") + "\n") }

proc requests(b: Bench) -> Result[List[Str], Error] {
  let log = b.scenario / "requests"
  let found = if log.exists() { log.read_lines()? } else { [] }
  if log.exists() { log.remove() }
  found
}

proc exported(b: Bench) -> Result[Any, Error] { json.read(b.out / "ada/posts.json")? }

pure ids(value: Any, key: Str) -> List[Str] { [json.get(post, ["tweet_id"], "").require(Str) ?? "" for post in json.get(value, [key], []).require(List[Any]) ?? []] }

proc state(b: Bench) -> Result[Any, Error] {
  let db = sqlite.open(b.out / "ada/archive.db")?
  json.decode(db.query("SELECT json FROM state")?.rows[0][0].require()?)?
}

proc staged(b: Bench) -> Result[List[Str], Error] { [entry.name for entry in fs.children(b.out / "ada")? if entry.name.ends_with(".tmp")] }

# Starts an archive whose next page never arrives, and returns once it waits.
proc waiting(b: Bench) -> Result[ProcessHandle, Error] {
  fault(b, "UserOriginalsTimeline/older", ["hang"])
  let handle = process.spawn_duplex(command(b, ["ada", "--cdp-url", b.scenario.display()]), 60s)?
  for _ in range(400) {
    let log = b.scenario / "requests"
    return handle when log.exists() and "UserOriginalsTimeline older" in log.read_lines()?
    time.sleep(50ms)
  }
  fail "the archive never asked for the second page"
}

const OWN = ["120", "116", "115", "114", "113", "112", "111", "110", "109", "108", "107", "106", "102", "101"]
const FIRST_RUN = [
  "UserByScreenName first", "UserOriginalsTimeline first", "UserOriginalsTimeline older", "UserRepliesTimeline first", "UserRepostsTimeline first",
  "TweetDetail 300", "TweetDetail 298",
]

test every_feed_and_thread_is_archived { |ctx|
  let b = bench(ctx)?
  let ran = save(b, ["--single-file"])?
  assert ran.code == 0, ran.err
  assert requests(b)? == FIRST_RUN
  let found = exported(b)?
  assert ids(found, "posts") == OWN
  assert ids(found, "context_posts") == ["300", "299", "205"]
  assert json.get(found, ["export_metadata", "collection", "reason"])? == "complete"
  assert json.get(found, ["export_metadata", "stats", "context_unreachable"])? == 1
  for operation in ["UserOriginalsTimeline", "UserRepliesTimeline", "UserRepostsTimeline"] {
    assert json.get(found, ["export_metadata", "collection", "feeds", operation, "kind"])? == "terminated"
  }
  for name in ["archive.html", "ada.html", "debug.json", "archive.db"] { assert (b.out / "ada" / name).exists()?, name }
  assert staged(b)?.len() == 0
}

test a_second_run_reads_only_the_newest_pages { |ctx|
  let b = bench(ctx)?
  assert save(b)?.code == 0
  let _ = requests(b)?
  let ran = save(b)?
  assert ran.code == 0, ran.err
  assert requests(b)? == ["UserByScreenName first", "UserOriginalsTimeline first", "UserRepliesTimeline first", "UserRepostsTimeline first"]
  let found = exported(b)?
  assert ids(found, "posts") == OWN
  assert json.get(found, ["export_metadata", "collection", "reason"])? == "up_to_date"
  assert json.get(found, ["export_metadata", "collection", "feeds", "UserOriginalsTimeline", "kind"])? == "terminated"
}

test a_searched_month_adds_posts_the_feeds_left_out { |ctx|
  let b = bench(ctx)?
  let ran = save(b, ["--history", "2021-11"])?
  assert ran.code == 0, ran.err
  let found = exported(b)?
  assert "103" in ids(found, "posts")
  assert json.get(found, ["export_metadata", "collection", "search", "ended"])? == 1
  assert json.get(found, ["export_metadata", "collection", "search", "added"])? == 1
  let _ = requests(b)?
  assert save(b, ["--history", "2021-11"])?.code == 0
  assert [line for line in requests(b)? if line.starts_with("SearchTimeline")] == []
}

# paced.xsh runs every wait at one percent, so a minute is 600 ms.
test searches_are_a_minute_apart_within_and_between_periods { |ctx|
  let b = bench(ctx)?
  let searches = b.scenario / "SearchTimeline"
  (searches / "2022-01-01-1.json").write((searches / "2021-11-01-2.json").read_text()?)
  let words = ["ada", "--cdp-url", b.scenario.display(), "--history", "2021-11..2022-01", "--collect-only"]
  let got = process.capture(command(b, words, script: "paced"))?
  assert got.status.exit_code()? == 0, got.stderr.decode_lossy()
  let times = [line.parse_int()? for line in (b.scenario / "searches").read_lines()?]
  assert times.len() == 3
  assert times[1] - times[0] >= 600, "between periods"
  assert times[2] - times[1] >= 600, "between pages"
}

proc searched(b: Bench) -> Result[List[Str], Error] { [line.split(" ")[1] for line in requests(b)? if line.starts_with("SearchTimeline")] }

test a_quiet_year_is_one_search_and_finished_months_are_left_out { |ctx|
  let b = bench(ctx)?
  let searches = b.scenario / "SearchTimeline"
  let empty = (searches / "2021-11-01-2.json").read_text()?
  (searches / "2021-04-01-1.json").write(empty)
  (searches / "2021-12-01-1.json").write(empty)
  assert save(b, ["--history", "2021-11"])?.code == 0
  let _ = requests(b)?
  assert save(b, ["--history", "2021-04..2021-12"])?.code == 0
  assert searched(b)? == ["2021-12-01-1", "2021-04-01-1"]
  assert json.get(exported(b)?, ["export_metadata", "collection", "search", "periods"])? == 3
  assert save(b, ["--history", "2021-05..2021-12"])?.code == 0
  assert searched(b)? == []
}

test a_year_that_x_cuts_short_is_searched_by_month { |ctx|
  let b = bench(ctx)?
  let searches = b.scenario / "SearchTimeline"
  (searches / "2021-12-01-1.json").write((searches / "2021-11-01-2.json").read_text()?)
  let ran = save(b, ["--history", "2021-10..2021-12"])?
  assert ran.code == 0, ran.err
  assert "2021-10 to 2021-12: 0 posts found, 0 new; X stopped before the end" in ran.err, ran.err
  assert searched(b)? == ["2021-12-01-1", "2021-11-01-1", "2021-11-01-2"]
  let found = json.get(exported(b)?, ["export_metadata", "collection", "search"])?
  assert json.get(found, ["periods"])? == 3
  assert json.get(found, ["ended"])? == 2
}

proc reply(connection: TcpConnection, files: Map[Str]) -> Result[Str, Error] {
  var seen = ""
  while "\r\n\r\n" not in seen { seen += (connection.recv(4096, timeout: 5s)?).decode_lossy() }
  let name = seen.split(" ")[1].split("?")[0]
  let body = files.get(name) ?? ""
  let head = if name in files { "200 OK\r\nContent-Type: image/jpeg" } else { "200 OK\r\nContent-Type: text/html" }
  connection.send(bytes.from_text(f"HTTP/1.1 {head}\r\nContent-Length: {body.byte_len()}\r\nConnection: close\r\n\r\n{body}"))
  connection.close()
  name
}

# Runs an archive while serving its media, and returns the names asked for.
proc serve(b: Bench, listener: TcpListener, files: Map[Str], words: List[Str]) -> Result[List[Str], Error] {
  let handle = process.spawn_duplex(command(b, ["ada", "--cdp-url", b.scenario.display(), @words]), 60s)?
  let asked: List[Str] = collect {
    while true {
      if let Ok(found) = handle.read_stdout(1, timeout: 0ms) {
        break when found == null
      } else {
        ()
      }

      if let Ok(connection) = listener.accept(timeout: 100ms) { yield reply(connection, files)? }
    }
  }
  let status = wait handle?
  assert status.ok
  asked
}

test media_is_saved_once_and_failures_are_reported { |ctx|
  let listener = net.listen("127.0.0.1", 0)?
  let b = bench(ctx, f"http://127.0.0.1:{listener.port}")?
  let picture = "picture ".repeat(100)?
  let files: Map[Str] = {"/pic.jpg": picture, "/high.mp4": picture}
  let _ = serve(b, listener, files, ["--max-media-size", "10"])?
  let folder = b.out / "ada/media"
  assert (fs.children(folder)? |> count) == 0
  let asked = serve(b, listener, files, [])?
  assert [name for name in asked if name == "/look.png"].len() == 3
  assert (folder / "112_0.jpg").read_text()? == picture
  assert fs.open_file(folder / "112_0.jpg")?.identity()? == fs.open_file(folder / "111_0.mp4")?.identity()?
  assert !(folder / "120_0.png").exists()?
  let report = json.read(b.out / "ada/debug.json")?
  assert json.get(report, ["media", "failed", 0, "filename"])? == "120_0.png"
  assert "error page" in json.get(report, ["media", "failed", 0, "error"])?.require(Str)?
  assert serve(b, listener, files, [])? == ["/look.png", "/look.png", "/look.png"]
  (folder / "112_0.jpg").remove()
  assert serve(b, listener, files, ["--export-only"])? == []
  let rebuilt = json.read(b.out / "ada/debug.json")?
  assert "downloads nothing" in json.get(rebuilt, ["media", "failed", 0, "error"])?.require(Str)?
}

test a_stop_signal_exports_what_was_saved_and_the_next_run_resumes { |ctx|
  for {signal, number} in [{signal: "INT", number: 2}, {signal: "TERM", number: 15}, {signal: "HUP", number: 1}] {
    let b = bench(ctx)?
    let handle = waiting(b)?
    process.kill_group(handle.pid, signal:)
    let ended = wait handle?
    assert ended.signaled(), signal
    assert ended.signal_number()? == number, signal
    resumes(b)
  }
}

proc resumes(b: Bench) {
  assert ids(exported(b)?, "posts") == ["112", "111", "110", "109", "102", "101"]
  assert json.get(state(b)?, ["cursors", "UserOriginalsTimeline"])? == "older"
  let _ = requests(b)?
  let ran = save(b)?
  assert ran.code == 0, ran.err
  assert requests(b)?[..3] == ["UserByScreenName first", "UserOriginalsTimeline older", "UserOriginalsTimeline first"]
  assert ids(exported(b)?, "posts") == OWN
}

test a_second_ctrl_c_ends_the_run_at_once { |ctx|
  let b = bench(ctx)?
  let handle = waiting(b)?
  let began = time.now()
  process.kill_group(handle.pid, signal: "INT")
  while true {
    let line = handle.read_stderr(65536, timeout: 10s)?
    break when line == null or "Ctrl-C again to force exit" in line.decode_lossy()
  }
  let _ = process.kill_group(handle.pid, signal: "INT")
  assert (wait handle?).signaled()
  assert time.now() - began < 10000
  assert staged(b)?.len() == 0
  let ran = save(b)?
  assert ran.code == 0, ran.err
  assert ids(exported(b)?, "posts") == OWN
}

test a_running_archive_locks_its_folder_and_survives_a_kill { |ctx|
  let b = bench(ctx)?
  let handle = waiting(b)?
  let other = save(b)?
  assert other.code == 1
  assert "Another run is using" in other.err, other.err
  process.kill_group(handle.pid, signal: "KILL")
  let _ = wait handle?
  let ran = save(b)?
  assert ran.code == 0, ran.err
  assert ids(exported(b)?, "posts") == OWN
}

test a_lost_browser_keeps_saved_pages { |ctx|
  let b = bench(ctx)?
  fault(b, "UserOriginalsTimeline/older", ["die"])
  let ran = save(b)?
  assert ran.code == 1
  assert "x download failed: Scan of UserOriginalsTimeline failed" in ran.err, ran.err
  assert json.get(state(b)?, ["cursors", "UserOriginalsTimeline"])? == "older"
  assert save(b)?.code == 0
  assert ids(exported(b)?, "posts") == OWN
}

test an_expired_cursor_restarts_the_feed { |ctx|
  let b = bench(ctx)?
  fault(b, "UserOriginalsTimeline/older", ["die"])
  assert save(b)?.code == 1
  let _ = requests(b)?
  fault(b, "UserOriginalsTimeline/older", ["400", "400"])
  let ran = save(b)?
  assert ran.code == 0, ran.err
  assert "X rejected the saved cursor" in ran.err
  assert requests(b)?[..5] == ["UserByScreenName first", "UserOriginalsTimeline older", "UserOriginalsTimeline older", "UserOriginalsTimeline first", "UserOriginalsTimeline older"]
  assert ids(exported(b)?, "posts") == OWN
}

test a_changed_account_stops_the_run_and_discards_the_answer { |ctx|
  let b = bench(ctx)?
  fault(b, "UserOriginalsTimeline/older", ["switch"])
  let ran = save(b)?
  assert ran.code == 1
  assert "The X account changed" in ran.err, ran.err
  let db = sqlite.open(b.out / "ada/archive.db")?
  assert db.query("SELECT COUNT(*) FROM posts WHERE tweet_id = '108'")?.rows[0][0] == 0
}

test an_account_change_during_a_page_load_discards_the_answer { |ctx|
  for key in ["UserByScreenName/first", "SearchTimeline/2021-11-01-1"] {
    let b = bench(ctx)?
    fault(b, key, ["switch"])
    let ran = save(b, ["--history", "2021-11", "--collect-only"])?
    assert ran.code == 1, key
    assert "The X account changed" in ran.err, ran.err
    let file = b.out / "ada/archive.db"
    continue if !file.exists()
    assert sqlite.open(file)?.query("SELECT COUNT(*) FROM posts WHERE tweet_id = '103'")?.rows[0][0] == 0
  }
}

test a_bot_check_stops_the_run_at_once { |ctx|
  for key in ["UserOriginalsTimeline/older", "SearchTimeline/2021-11-01-1"] {
    let b = bench(ctx)?
    fault(b, key, ["challenge"])
    if "Search" not in key { (b.scenario / "UserOriginalsTimeline/older.json").write("<script>window._cf_chl_opt = {}</script>") }
    let ran = save(b, ["--history", "2021-11", "--collect-only"])?
    assert ran.code == 1, key
    assert "complete the check" in ran.err, ran.err
    assert [line for line in requests(b)? if line == key.replace("/", with: " ")].len() == 1, key
  }
}

test limits_and_passing_errors_are_retried { |ctx|
  let b = bench(ctx)?
  fault(b, "UserOriginalsTimeline/older", ["429", "error", "429", "503"])
  let ran = save(b)?
  assert ran.code == 0, ran.err
  assert "paused after rate_limit" in ran.err and "paused after query" in ran.err and "paused after network" in ran.err
  assert ids(exported(b)?, "posts") == OWN
}

test lasting_refusals_end_the_run { |ctx|
  for {kind, says} in [
    {kind: "429", says: "X rate limit reached"}, {kind: "error", says: "Query: Unspecified"}, {kind: "401", says: "X rejected the session"},
    {kind: "garbage", says: "X returned invalid JSON"}, {kind: "strange", says: "X changed its profile timeline response"},
  ] {
    let b = bench(ctx)?
    fault(b, "UserOriginalsTimeline/older", [kind for _ in range(12)])
    let ran = save(b)?
    assert ran.code == 1, kind
    assert says in ran.err, ran.err
    assert json.get(state(b)?, ["cursors", "UserOriginalsTimeline"])? == "older", kind
  }
}

test a_missing_parent_is_asked_for_again_after_a_failure { |ctx|
  let b = bench(ctx)?
  fault(b, "TweetDetail/300", ["garbage"])
  let ran = save(b)?
  assert ran.code == 0, ran.err
  assert json.get(exported(b)?, ["export_metadata", "stats", "context_failed"])? == 1
  assert save(b)?.code == 0
  let found = exported(b)?
  assert "300" in ids(found, "context_posts")
  assert json.get(found, ["export_metadata", "stats", "context_failed"])? == 0
}

test a_missing_parent_is_asked_for_six_times_at_most { |ctx|
  let b = bench(ctx)?
  fault(b, "TweetDetail/300", ["garbage" for _ in range(12)])
  for _ in range(8) { assert save(b)?.code == 0 }
  assert [line for line in requests(b)? if line == "TweetDetail 300"].len() == 6
}

test a_post_id_that_is_not_a_number_is_refused { |ctx|
  let b = bench(ctx)?
  let thread = b.scenario / "TweetDetail/300.json"
  thread.write(thread.read_text()?.replace("\"300\"", with: "\"300/../../x\""))
  let ran = save(b)?
  assert ran.code == 0, ran.err
  assert json.get(exported(b)?, ["export_metadata", "stats", "context_failed"])? == 1
  let db = sqlite.open(b.out / "ada/archive.db")?
  assert db.query("SELECT COUNT(*) FROM posts WHERE tweet_id LIKE '%/%'")?.rows[0][0] == 0
}

test accounts_that_cannot_be_read_are_named { |ctx|
  let b = bench(ctx)?
  let lookup = b.scenario / "UserByScreenName/first.json"
  let body = lookup.read_text()?
  lookup.write(body.replace("\"protected\": false", with: "\"protected\": true"))
  let closed = save(b)?
  assert closed.code == 1 and "@ada is protected" in closed.err, closed.err
  lookup.write("{\"data\":{}}")
  let unknown = save(b)?
  assert unknown.code == 1 and "could not resolve @ada" in unknown.err, unknown.err
  (b.scenario / "viewer").write("\n")
  let signed_out = save(b)?
  assert signed_out.code == 1 and "not signed in to X" in signed_out.err, signed_out.err
  assert !(b.out / "ada").exists()?
}

test an_export_needs_no_browser { |ctx|
  let b = bench(ctx)?
  let none = go(b, ["ada", "--export-only"])?
  assert none.code == 1 and "There is no archive in" in none.err, none.err
  assert save(b, ["--collect-only"])?.code == 0
  assert !(b.out / "ada/posts.json").exists()?
  let _ = requests(b)?
  let ran = go(b, ["ada", "--export-only"])?
  assert ran.code == 0, ran.err
  assert requests(b)?.len() == 0
  let first = (b.out / "ada/archive.html").read_text()?
  assert ids(exported(b)?, "posts") == OWN
  assert go(b, ["ada", "--export-only", "--no-render"])?.code == 0
  assert (b.out / "ada/archive.html").read_text()? == first
}

test a_hashtag_inside_a_link_stays_part_of_it { |ctx|
  let b = bench(ctx)?
  let feed = b.scenario / "UserOriginalsTimeline/first.json"
  let text = feed.read_text()?.replace("A photo https://t.co/pic", with: "Some #maths at https://t.co/a")
  feed.write(text.replace("https://example.com/a\"", with: "https://example.com/a#maths\""))
  assert save(b)?.code == 0
  let page = (b.out / "ada/archive.html").read_text()?
  assert "Some <a class=\"hashtag\"" in page
  assert "<a href=\"https://example.com/a#maths\" rel=\"noopener\">example.com/a</a>" in page
}

test a_failed_page_leaves_the_other_files_whole { |ctx|
  let b = bench(ctx)?
  assert save(b, ["--collect-only"])?.code == 0
  (b.out / "ada/archive.html/blocked").mkdir()
  (b.out / "ada/.posts.json.left.tmp").write("cut")
  let ran = go(b, ["ada", "--export-only"])?
  assert ran.code == 1 and "Rendering failed" in ran.err, ran.err
  assert ids(exported(b)?, "posts") == OWN
  assert staged(b)?.len() == 0
}

test a_status_address_downloads_only_its_video { |ctx|
  let listener = net.listen("127.0.0.1", 0)?
  let b = bench(ctx, f"http://127.0.0.1:{listener.port}")?
  let injected = (b.home.parent() / "x-archive-core/test/fixtures/profile-feeds/TweetDetail/300.json").read_text()?
  var body = json.decode(injected)?.require(Map[Any])?
  let instructions = json.get(body, ["data", "threaded_conversation_with_injections_v2", "instructions"], null).require(List[Any]) ?? []
  var entries = json.get(instructions[0], ["entries"], null).require(List[Any]) ?? []
  var rebuilt_entries: List[Any] = []
  for entry in entries {
    let content_any = json.get(entry, ["content", "itemContent"], null)
    if content_any == null { rebuilt_entries += [entry]; continue }
    var content = content_any.require(Map[Any])?
    let result_any = json.get(content, ["tweet_results", "result"], null)
    if result_any == null { rebuilt_entries += [entry]; continue }
    var result = result_any.require(Map[Any])?
    if (json.get(result, ["rest_id"], null).require(Str)? ?? "") == "300" {
      var legacy = json.get(result, ["legacy"], null).require(Map[Any])?
      legacy["extended_entities"] = {media: [{type: "video", media_url_https: "https://pbs.twimg.com/media/video_thumb.jpg", video_info: {duration_millis: 42000, variants: [{bitrate: 2176000, content_type: "video/mp4", url: f"http://127.0.0.1:{listener.port}/ext/tweet_video/300_hi.mp4?tag=12"}, {bitrate: 832000, content_type: "video/mp4", url: f"http://127.0.0.1:{listener.port}/ext/tweet_video/300_lo.mp4?tag=12"}]}}]}
      result["legacy"] = legacy
      content["tweet_results"] = {result: result}
      var rebuilt_entry = entry.require(Map[Any])?
      rebuilt_entry["content"] = content
      rebuilt_entries += [rebuilt_entry]
    } else {
      rebuilt_entries += [entry]
    }
  }
  entries = rebuilt_entries
  var first_instruction = instructions[0].require(Map[Any])?
  first_instruction["entries"] = entries
  let rebuilt: List[Any] = [first_instruction] + instructions[1..]
  var conv = json.get(body, ["data", "threaded_conversation_with_injections_v2"], null).require(Map[Any])?
  conv["instructions"] = rebuilt
  var data = json.get(body, ["data"], null).require(Map[Any])?
  data["threaded_conversation_with_injections_v2"] = conv
  body["data"] = data
  let written = json.encode(body)?
  assert "300_hi.mp4" in written, "video URL missing from rewritten fixture"
  (b.scenario / "TweetDetail/300.json").write(written)
  let handle = process.spawn_duplex(process.command_argv(b.xsh, [b.xsh.display(), (b.home / "fixtures/fast.xsh").display(), "https://x.com/eve/status/300", "--out", b.out.display(), "--cdp-url", b.scenario.display()], env: {XSH_MODULE_PATH: b.home.display(), X_ARCHIVE_SHADOWDRIVER: (b.dir / "driver").display()}), 60s)?
  let asked: List[Str] = collect {
    while true {
      if let Ok(found) = handle.read_stdout(1, timeout: 0ms) { break when found == null } else { () }
      if let Ok(connection) = listener.accept(timeout: 100ms) { yield reply(connection, {"/ext/tweet_video/300_hi.mp4": "video ".repeat(100)?})? }
    }
  }
  let _ = wait handle?
  let _ = asked
  let eve = b.out / "eve"
  assert (eve / "posts.json").exists()?, "no posts.json for the author"
  let found = json.read(eve / "posts.json")?
  assert ids(found, "posts") == ["300"]
  let media = [entry.name for entry in fs.children(eve / "media")?]
  assert media == ["300_0.mp4"], "expected only the video, got " + media.join(", ")
  assert json.get(found, ["export_metadata", "collection", "reason"])? == "single_post"
}

test wrong_usage_exits_with_two { |ctx|
  let b = bench(ctx)?
  for words in [["ada", "--wat"], ["a b"], ["ada", "--history", "2021-13"], ["ada", "--export-only", "--collect-only"], ["ada", "--max-media-size", "big"], ["--single-file"]] {
    let ran = go(b, words)?
    assert ran.code == 2, words.join(" ")
    assert "Usage: x-profile" in ran.err
  }
}

test a_dangling_out_symlink_names_the_missing_target { |ctx|
  let b = bench(ctx)?
  let link = b.dir / "dl"
  fs.symlink(b.dir / "absent-volume", link)?
  let argv = [b.xsh.display(), (b.home / "fixtures/fast.xsh").display(), "ada", "--out", f"{link}/x", "--cdp-url", b.scenario.display(), "--offline"]
  let got = process.capture(process.command_argv(b.xsh, argv, env: {XSH_MODULE_PATH: b.home.display(), X_ARCHIVE_SHADOWDRIVER: (b.dir / "driver").display()}))?
  let ran = Ran(got.status.exit_code() ?? 255, got.stderr.decode_lossy())
  assert ran.code == 2, ran.err
  assert "passes through" in ran.err and "absent-volume" in ran.err, ran.err
}

test an_archive_from_the_first_schema_is_upgraded { |ctx|
  let b = bench(ctx)?
  (b.out / "ada").mkdir()
  let db = sqlite.open(b.out / "ada/archive.db")?
  for sql in [
    "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)", "INSERT INTO meta VALUES ('schema_version', '1')",
    "CREATE TABLE posts (target_user_id TEXT NOT NULL, tweet_id TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY (target_user_id, tweet_id))",
    "CREATE TABLE state (target_user_id TEXT PRIMARY KEY, json TEXT NOT NULL)",
    "CREATE TABLE context_posts (target_user_id TEXT NOT NULL, tweet_id TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY (target_user_id, tweet_id))",
    "CREATE TABLE context_pages (target_user_id TEXT NOT NULL, focal_id TEXT NOT NULL, status TEXT NOT NULL, fetched_at TEXT NOT NULL, PRIMARY KEY (target_user_id, focal_id))",
    "INSERT INTO posts VALUES ('100', '50', '{\"tweet_id\":\"50\",\"status\":\"available\",\"full_text\":\"From long ago\",\"first_seen_at\":\"2020-01-01T00:00:00.000Z\"}')",
  ] { let _ = db.execute(sql)? }
  db.close()
  let ran = save(b)?
  assert ran.code == 0, ran.err
  let found = exported(b)?
  assert ids(found, "posts") == [@OWN, "50"]
}
