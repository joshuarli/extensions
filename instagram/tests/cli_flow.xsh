use archive_db
use browser
use fsutil
use layout
use model
use support
use video

type Bench = {dir: Path, home: Path, xsh: Path, scenario: Path, out: Path, driver: Path}
type Served = {code: Int, out: Str, err: Str, asked: List[Str]}
type Ran = {code: Int, out: Str, err: Str}

proc form_body(friendly: Str) -> Result[Str, Error] {
  "doc_id=111&fb_api_req_friendly_name=" + fsutil.encode_uri_component(friendly) + "&variables=" + fsutil.encode_uri_component("{}")
}

proc bench(ctx: TestContext, media_base: Str) -> Result[Bench, Error] {
  let dir = test.temp_dir(ctx)?
  let home = support.home(ctx)?
  let scenario = dir / "scenario"
  scenario.mkdir()?
  let out = dir / "out"
  let driver = support.driver_script(ctx, dir)?
  fsutil.write_atomic_text(scenario / "viewer", "fixture-account\n")?
  fsutil.write_atomic_text(scenario / "page-text", "Saved\n")?
  let capture_dir = scenario / "capture"
  capture_dir.mkdir()?
  fsutil.write_atomic_text(capture_dir / "profile.form", form_body("PolarisProfilePostsQuery")? + "\n")?
  fsutil.write_atomic_text(capture_dir / "tagged.form", form_body("PolarisProfileTaggedTabContentQuery")? + "\n")?
  fsutil.write_atomic_text(scenario / "saved/codes.txt", "img1\nsaved1\n")?
  let base = if media_base == "" { "https://cdn" } else { media_base }
  let timeline_text = (home / "tests/fixtures/timeline-profile.json").read_text()?.replace("https://cdn/", with: base + "/")
  let tagged_text = (home / "tests/fixtures/tagged-page.json").read_text()?.replace("https://cdn/", with: base + "/")
  let timeline = match json.decode(timeline_text)?.require(List[Any]) {
    Ok(found) => found
    Err(_) => { fail "timeline fixture is not a list" }
  }
  let tagged = match json.decode(tagged_text)?.require(List[Any]) {
    Ok(found) => found
    Err(_) => { fail "tagged fixture is not a list" }
  }
  let profile_dir = scenario / "profile-posts"
  profile_dir.mkdir()?
  fsutil.write_atomic_text(profile_dir / "first.json", json.encode(make_payload("xdt_api__v1__feed__user_timeline_graphql_connection", timeline, false, null))?)?
  let tagged_dir = scenario / "profile-tagged"
  tagged_dir.mkdir()?
  fsutil.write_atomic_text(tagged_dir / "first.json", json.encode(make_payload("xdt_api__v1__usertags__user_id__feed_connection", tagged, false, null))?)?
  Bench(dir: dir, home: home, xsh: support.xsh_binary(ctx)?, scenario: scenario, out: out, driver: driver)
}

proc make_payload(connection_key: Str, posts: List[Any], has_next: Bool, cursor: Str?) -> Map[Any] {
  var info: Map[Any] = {has_next_page: has_next}
  if cursor == null { info["end_cursor"] = null } else { info["end_cursor"] = cursor }
  var edges: List[Any] = []
  for post in posts { edges += [{node: post}] }
  let connection: Map[Any] = {edges: edges, page_info: info}
  var data: Map[Any] = {}
  data[connection_key] = connection
  let wrapped: Map[Any] = {data: data, errors: [], errorSummary: null}
  wrapped
}

proc set_profile_posts(b: Bench, key: Str, posts: List[Any], has_next: Bool, cursor: Str?) -> Result[Unit, Error] {
  let payload = make_payload("xdt_api__v1__feed__user_timeline_graphql_connection", posts, has_next, cursor)
  let dir = b.scenario / "profile-posts"
  dir.mkdir()?
  fsutil.write_atomic_text(dir / (key + ".json"), json.encode(payload)?)?
}

proc set_saved_codes(b: Bench, codes: List[Str]) -> Result[Unit, Error] {
  fsutil.write_atomic_text(b.scenario / "saved/codes.txt", codes.join("\n") + "\n")?
}

proc image_node(code: Str, username: Str, url: Str, caption: Str?) -> Map[Any] {
  let candidates: List[Any] = [{url: url, width: 100, height: 100}]
  let versions: Map[Any] = {candidates: candidates}
  var node: Map[Any] = {code: code, user: {username: username}, image_versions2: versions}
  if caption != null { node["caption"] = {text: caption} }
  node
}

proc media_ref(url: Str, kind: Str) -> Map[Any] {
  let ref: Map[Any] = {url: url, kind: kind, width: 100, height: 100}
  ref
}

proc plain_post(code: Str, username: Str?, post_type: Str, caption: Str?, media: List[Map[Any]]) -> Map[Any] {
  let post: Map[Any] = {shortcode: code, username: username, postType: post_type, caption: caption, media: media}
  post
}

proc seed_archive(b: Bench, kind: Str, key: Str, posts: List[Map[Any]]) -> Result[Unit, Error] {
  var state = model.empty_collection(kind, key)
  var membership: Map[Any] = {}
  for post in posts {
    let code = model.as_text(json.get(post, ["shortcode"], null)) ?? ""
    let username = model.as_text(json.get(post, ["username"], null))
    let post_type = model.as_text(json.get(post, ["postType"], null)) ?? "image"
    membership[code] = {shortcode: code, username: username, postType: post_type, capturedAt: "2026-11-25T00:00:00Z", complete: false}
  }
  state["membership"] = membership
  let dir = b.out / ("@" + key)
  dir.mkdir()?
  fsutil.write_atomic_text(dir / "state.json", model.encode_collection(state))?
  var lines = ""
  for post in posts { lines += json.encode(post)? + "\n" }
  fsutil.write_atomic_text(dir / "records.jsonl", lines)?
}

proc plan(b: Bench, words: List[Str]) -> Command {
  let env = {
    XSH_MODULE_PATH: b.home.display(),
    INSTAGRAM_ARCHIVE_SHADOWDRIVER: b.driver.display(),
  }
  let argv = [b.xsh.display(), (b.home / "fixtures/fast.xsh").display(), @words, "--out", b.out.display(), "--cdp-url", b.scenario.display()]
  process.command_argv(b.xsh, argv, env: env)
}

proc go(b: Bench, words: List[Str]) -> Result[Ran, Error] {
  let got = process.capture(plan(b, words))?
  Ran(code: got.status.exit_code() ?? 255, out: got.stdout.decode_lossy(), err: got.stderr.decode_lossy())
}

proc clear_requests(b: Bench) -> Result[Unit, Error] {
  fsutil.remove_if_exists(b.scenario / "requests")
}

proc requests(b: Bench) -> Result[List[Str], Error] {
  let log = b.scenario / "requests"
  if !(log.exists()?) { return [] }
  log.read_lines()?
}

proc reply(connection: TcpConnection, files: Map[Str]) -> Result[Str, Error] {
  var seen = ""
  while "\r\n\r\n" not in seen {
    let chunk = connection.recv(4096, timeout: 5s)?
    seen += chunk.decode_lossy()
  }
  let name = seen.split(" ")[1].split("?")[0]
  let body = files.get(name) ?? ""
  let present = name in files
  let head = if present { "200 OK" } else { "404 Not Found" }
  connection.send(bytes.from_text(f"HTTP/1.1 {head}\r\nContent-Length: {body.byte_len()}\r\nConnection: close\r\n\r\n{body}"))
  connection.close()
  name
}

proc serve(b: Bench, listener: TcpListener, files: Map[Str], words: List[Str]) -> Result[Served, Error] {
  let handle = process.spawn_duplex(plan(b, words), 120s)?
  var asked: List[Str] = []
  var out = ""
  var err = ""
  while true {
    var done = false
    match handle.read_stdout(65536, timeout: 0ms) {
      Ok(chunk) => {
        if chunk == null { done = true } else { out += (chunk ?? b"").decode_lossy() }
      }
      Err(_) => ()
    }
    match handle.read_stderr(65536, timeout: 0ms) {
      Ok(chunk) => {
        if chunk != null { err += (chunk ?? b"").decode_lossy() }
      }
      Err(_) => ()
    }
    if done { break }
    match listener.accept(timeout: 50ms) {
      Ok(connection) => { asked += [reply(connection, files)?] }
      Err(_) => ()
    }
  }
  let status = wait handle?
  Served(code: status.exit_code() ?? 255, out: out, err: err, asked: asked)
}

test scan_profile_pages_resumes_and_limits { |ctx|
  let b = bench(ctx, "")?
  let first: List[Any] = [image_node("p1", "alice", "https://cdn/p1.jpg", "one")]
  let second: List[Any] = [image_node("p2", "alice", "https://cdn/p2.jpg", "two")]
  let _ = set_profile_posts(b, "first", first, true, "page2")?
  let _ = set_profile_posts(b, "page2", second, false, "end")?
  let ran = go(b, ["scan", "@alice"])?
  assert ran.code == 0, ran.err
  assert "scan: 2 post(s) recorded, 0 media file(s) downloaded, 0 skipped." in ran.out, ran.out
  assert requests(b)? == ["navigate /", "navigate /alice/", "query PolarisProfilePostsQuery first", "query PolarisProfilePostsQuery page2"]
  let db = sqlite.open(b.out / "archive.db")?
  let rows = db.query("SELECT shortcode FROM posts ORDER BY id")?.rows
  assert rows.len() == 2 and rows[0][0].require(Str)? == "p1" and rows[1][0].require(Str)? == "p2"
  let complete = db.query("SELECT complete FROM collections WHERE key = 'alice'")?.rows[0][0].require(Int)?
  assert complete == 1
  let _ = db.close()
  let _ = clear_requests(b)?
  let again = go(b, ["scan", "@alice"])?
  assert again.code == 0 and ("scan: 0 post(s) recorded" in again.out), again.out + again.err
  assert requests(b)? == ["navigate /", "navigate /alice/", "query PolarisProfilePostsQuery first", "query PolarisProfilePostsQuery page2"]
  let limited = bench(ctx, "")?
  let posts: List[Any] = [
    image_node("l1", "alice", "https://cdn/l1.jpg", null),
    image_node("l2", "alice", "https://cdn/l2.jpg", null),
    image_node("l3", "alice", "https://cdn/l3.jpg", null),
  ]
  let _ = set_profile_posts(limited, "first", posts, false, null)?
  let part = go(limited, ["scan", "@alice", "--limit", "2"])?
  assert part.code == 0 and ("scan: 2 post(s) recorded" in part.out), part.out + part.err
  let db2 = sqlite.open(limited.out / "archive.db")?
  let state = db2.query("SELECT complete FROM collections WHERE key = 'alice'")?.rows[0][0].require(Int)?
  assert state == 0
  let _ = db2.close()
  let _ = clear_requests(limited)?
  let rest = go(limited, ["scan", "@alice", "--limit", "5"])?
  assert rest.code == 0 and ("scan: 1 post(s) recorded" in rest.out), rest.out + rest.err
  let db3 = sqlite.open(limited.out / "archive.db")?
  assert db3.query("SELECT COUNT(*) FROM posts")?.rows[0][0].require(Int)? == 3
  let _ = db3.close()
}

test tagged_saved_and_info_labels { |ctx|
  let b = bench(ctx, "")?
  let tagged = go(b, ["scan", "--tagged", "@alice"])?
  assert tagged.code == 0, tagged.err
  assert requests(b)? == ["navigate /", "navigate /alice/tagged/", "query PolarisProfileTaggedTabContentQuery first"], json.encode(requests(b)?)?
  let _ = clear_requests(b)?
  let saved = go(b, ["scan", "--saved"])?
  assert saved.code == 0, saved.err
  assert "navigate /saved/all-posts/" in requests(b)?
  let info = go(b, ["info"])?
  assert info.code == 0, info.err
  assert "2 collection(s)" in info.out, info.out
  assert "Tagged from @alice:" in info.out and "Saved from @" in info.out, info.out
  let db = sqlite.open(b.out / "archive.db")?
  let keys = db.query("SELECT key FROM collections ORDER BY key")?.rows
  assert keys.len() == 2
  let tagged_count = db.query("SELECT COUNT(*) FROM posts WHERE collection = 'alice-tagged'")?.rows[0][0].require(Int)?
  assert tagged_count >= 1
  let saved_codes = db.query("SELECT shortcode FROM posts WHERE collection = 'account-saved' ORDER BY id")?.rows
  assert saved_codes.len() == 2 and saved_codes[0][0].require(Str)? == "img1"
  let _ = db.close()
}

test following_pages_retries_and_does_not_bind_an_archive { |ctx|
  let b = bench(ctx, "")?
  fsutil.write_atomic_text(b.scenario / "following/first.json", "{\"users\":[{\"username\":\"bob\"},{\"username\":\"carol\"}],\"next_max_id\":\"page2\"}")?
  fsutil.write_atomic_text(b.scenario / "following/page2.json", "{\"users\":[{\"username\":\"dave\"}],\"next_max_id\":null}")?
  let ran = go(b, ["following"])?
  assert ran.code == 0, ran.err
  assert ran.out == "bob\ncarol\ndave\n", ran.out
  assert requests(b)? == ["navigate /", "fetch following first", "fetch following page2"]
  assert !(b.out / "archive.db").exists()?
  let _ = clear_requests(b)?
  fsutil.write_atomic_text(b.scenario / "following/first.faults", "500\n")?
  let retried = go(b, ["following"])?
  assert retried.code == 0, retried.err
  assert retried.out == "bob\ncarol\ndave\n", retried.out
  assert "paused after HTTP 500; retrying." in retried.err, retried.err
  let _ = clear_requests(b)?
  fsutil.write_atomic_text(b.scenario / "following/first.faults", "500\n500\n500\n500\n")?
  let lasting = go(b, ["following"])?
  assert lasting.code == 1, lasting.out + lasting.err
  assert "failed after retries (HTTP 500)" in lasting.err, lasting.err
  assert [line for line in requests(b)? if line == "fetch following first"].len() == 4
  let _ = clear_requests(b)?
  fsutil.write_atomic_text(b.scenario / "following/first.faults", "429\n")?
  let limited = go(b, ["following"])?
  assert limited.code == 3, limited.out + limited.err
  assert "Instagram job parked:" in limited.err, limited.err
  assert [line for line in requests(b)? if line == "fetch following first"].len() == 1
}

test get_downloads_deduplicates_limits_and_skips_large { |ctx|
  let listener = net.listen("127.0.0.1", 0)?
  let base = f"http://127.0.0.1:{listener.port}"
  let b = bench(ctx, base)?
  let posts: List[Map[Any]] = [
    plain_post("p1", "alice", "image", "first", [media_ref(base + "/shared.jpg", "image")]),
    plain_post("p2", "alice", "image", "second", [media_ref(base + "/copy.jpg", "image")]),
    plain_post("car1", "alice", "carousel", null, [media_ref(base + "/one.jpg", "image"), media_ref(base + "/clip.mp4", "video")]),
    plain_post("vid1", "alice", "video", null, [media_ref(base + "/low.mp4", "video")]),
  ]
  let _ = seed_archive(b, "profile", "alice", posts)?
  let files: Map[Str] = {
    "/shared.jpg": "photo bytes",
    "/copy.jpg": "photo bytes",
    "/one.jpg": "carousel image",
    "/clip.mp4": "carousel video",
    "/low.mp4": "low video",
  }
  let served = serve(b, listener, files, ["get", "@alice", "--expected-account-id", "fixture-account"])?
  assert served.code == 0, served.err
  assert "get: 0 post(s) recorded, 5 media file(s) downloaded, 0 skipped." in served.out, served.out
  let folder = b.out / "@alice/media"
  assert (folder / "p1.jpg").read_text()? == "photo bytes"
  assert (folder / "p2.jpg").read_text()? == "photo bytes"
  assert fs.open_file(folder / "p1.jpg")?.identity()? == fs.open_file(folder / "p2.jpg")?.identity()?
  assert (folder / "car1_1.jpg").read_text()? == "carousel image"
  assert (folder / "car1_2.mp4").read_text()? == "carousel video"
  assert (folder / "vid1.mp4").read_text()? == "low video"
  let reqs = requests(b)?
  let vid_id = match model.shortcode_to_media_id("vid1") { Ok(found) => found, Err(_) => "" }
  assert f"fetch media-info {vid_id}" in reqs, json.encode(reqs)?
  let db = sqlite.open(b.out / "archive.db")?
  let complete = db.query("SELECT COUNT(*) FROM membership WHERE complete = 1")?.rows[0][0].require(Int)?
  assert complete == 4
  assert db.query("SELECT COUNT(*) FROM media_files")?.rows[0][0].require(Int)? == 5
  let _ = db.close()
  let _ = clear_requests(b)?
  let again = go(b, ["get", "@alice"])?
  assert again.code == 0 and ("get: 0 post(s) recorded, 0 media file(s) downloaded, 0 skipped." in again.out), again.out + again.err
  assert requests(b)? == ["navigate /"]
  let limited = bench(ctx, base)?
  let two: List[Map[Any]] = [
    plain_post("m1", "alice", "image", null, [media_ref(base + "/shared.jpg", "image")]),
    plain_post("m2", "alice", "image", null, [media_ref(base + "/copy.jpg", "image")]),
  ]
  let _ = seed_archive(limited, "profile", "alice", two)?
  let part = serve(limited, listener, files, ["get", "@alice", "--expected-account-id", "fixture-account", "--limit", "1"])?
  assert part.code == 0, part.err
  assert (limited.out / "@alice/media/m1.jpg").exists()? and !(limited.out / "@alice/media/m2.jpg").exists()?
  let rest = serve(limited, listener, files, ["get", "@alice", "--limit", "5"])?
  assert rest.code == 0, rest.err
  assert (limited.out / "@alice/media/m2.jpg").exists()?
  let capped = bench(ctx, base)?
  let _ = seed_archive(capped, "profile", "alice", two)?
  let skipped = serve(capped, listener, files, ["get", "@alice", "--expected-account-id", "fixture-account", "--max-media-size", "2"])?
  assert skipped.code == 0, skipped.err
  assert "0 media file(s) downloaded, 2 skipped." in skipped.out, skipped.out
  assert !(capped.out / "@alice/media/m1.jpg").exists()?
  let resumed = serve(capped, listener, files, ["get", "@alice", "--max-media-size", "0"])?
  assert resumed.code == 0, resumed.err
  assert (capped.out / "@alice/media/m1.jpg").exists()?
}

test media_failures_skip_and_post_page_resolution { |ctx|
  let listener = net.listen("127.0.0.1", 0)?
  let base = f"http://127.0.0.1:{listener.port}"
  let b = bench(ctx, base)?
  let _ = set_saved_codes(b, ["abc", "missing"])?
  let scripts_dir = b.scenario / "post-scripts"
  scripts_dir.mkdir()?
  let scripts = (b.home / "tests/fixtures/post-scripts.json").read_text()?.replace("https://cdn/", with: base + "/")
  fsutil.write_atomic_text(scripts_dir / "abc.json", scripts)?
  assert go(b, ["scan", "--saved"])?.code == 0
  let files: Map[Str] = {"/big.jpg": "abc image", "/big.mp4": "abc video"}
  let served = serve(b, listener, files, ["get", "--saved"])?
  assert served.code == 0, served.err
  assert "get: 0 post(s) recorded, 0 media file(s) downloaded, 0 skipped." in served.out, served.out
  assert "2 failed" in served.err, served.err
  let reqs = requests(b)?
  assert "navigate /p/abc/" in reqs and "navigate /p/missing/" in reqs, json.encode(reqs)?
  let db = sqlite.open(b.out / "archive.db")?
  let complete_abc = db.query("SELECT complete FROM membership WHERE collection = 'account-saved' AND shortcode = 'abc'")?.rows[0][0].require(Int)?
  let complete_missing = db.query("SELECT complete FROM membership WHERE collection = 'account-saved' AND shortcode = 'missing'")?.rows[0][0].require(Int)?
  assert complete_abc == 0 and complete_missing == 0
  let _ = db.close()
}

test post_url_records_and_downloads_only_that_post { |ctx|
  let b = bench(ctx, "https://cdn")?
  let scripts_dir = b.scenario / "post-scripts"
  scripts_dir.mkdir()?
  fsutil.write_atomic_text(scripts_dir / "abc.json", (b.home / "tests/fixtures/post-scripts.json").read_text()?)?
  let ran = go(b, ["https://www.instagram.com/p/abc/"])?
  assert ran.code == 0, ran.err
  assert "post: 1 post(s) recorded" in ran.out, ran.out
  assert "navigate /p/abc/" in requests(b)?, json.encode(requests(b)?)?
  let db = sqlite.open(b.out / "archive.db")?
  let rows = db.query("SELECT shortcode FROM posts WHERE collection = 'post-abc'")?.rows
  assert rows.len() == 1 and rows[0][0].require(Str)? == "abc"
  let kind = db.query("SELECT kind FROM collections WHERE key = 'post-abc'")?.rows[0][0].require(Str)?
  assert kind == "post", kind
  let _ = db.close()
  let second = go(b, ["https://www.instagram.com/p/abc/"])?
  assert second.code == 0, second.err
  assert "post: 0 post(s) recorded" in second.out, second.out
}

test challenge_rate_limit_and_graphql_failures_park_or_stop { |ctx|
  let b = bench(ctx, "")?
  fsutil.write_atomic_text(b.scenario / "profile-posts/first.faults", "429\n")?
  let limited = go(b, ["scan", "@alice"])?
  assert limited.code == 3, limited.out + limited.err
  assert "Instagram job parked:" in limited.err, limited.err
  let parked = (b.out / "job.json").read_text()?
  assert "\"reason\": \"rate_limit\"" in parked and "\"operation\": \"profile.posts\"" in parked and "\"collection\": \"alice\"" in parked, parked
  assert "\"lastCompleted\": null" in parked
  assert [line for line in requests(b)? if line == "query PolarisProfilePostsQuery first"].len() == 1
  let _ = clear_requests(b)?
  let blocked = go(b, ["scan", "@alice"])?
  assert blocked.code == 1 and "No work was started. Pass --resume" in blocked.err, blocked.err
  assert requests(b)? == []
  fsutil.remove_if_exists(b.scenario / "profile-posts/first.faults")?
  let resumed = go(b, ["scan", "@alice", "--resume"])?
  assert resumed.code == 0, resumed.err
  assert !(b.out / "job.json").exists()?
  for {kind, code, reason, says, attempts} in [
    {kind: "error", code: 3, reason: "unrecognized", says: "Query: Unspecified", attempts: 1},
    {kind: "strange", code: 1, reason: "shape", says: "no feed connection", attempts: 1},
    {kind: "garbage", code: 1, reason: "shape", says: "non-JSON", attempts: 1},
    {kind: "500\n500\n500\n500", code: 1, reason: "transport", says: "failed after retries (HTTP 500)", attempts: 4},
    {kind: "0\n0\n0\n0", code: 1, reason: "transport", says: "failed after retries (HTTP 0)", attempts: 4},
  ] {
    let fresh = bench(ctx, "")?
    fsutil.write_atomic_text(fresh.scenario / "profile-posts/first.faults", kind + "\n")?
    let ran = go(fresh, ["scan", "@alice"])?
    assert ran.code == code, kind + ": " + ran.err
    assert says in ran.err, kind + ": " + ran.err
    let marker = (fresh.out / "job.json").read_text()?
    assert f"\"reason\": \"{reason}\"" in marker, kind + ": " + marker
    let queries = [line for line in requests(fresh)? if line == "query PolarisProfilePostsQuery first"]
    assert queries.len() == attempts, kind + ": " + json.encode(queries)?
  }
  let unauthenticated = bench(ctx, "")?
  fsutil.write_atomic_text(unauthenticated.scenario / "following/first.faults", "401\n")?
  let rejected = go(unauthenticated, ["following"])?
  assert rejected.code == 3 and "Instagram rejected the session for following." in rejected.err, rejected.out + rejected.err
  assert !(unauthenticated.out / "job.json").exists()?
  let challenged = bench(ctx, "")?
  fsutil.write_atomic_text(challenged.scenario / "challenge", "yes")?
  let stopped = go(challenged, ["scan", "@alice"])?
  assert stopped.code == 3 and "Instagram job parked:" in stopped.err, stopped.out + stopped.err
  assert "security checkpoint" in stopped.err, stopped.err
  assert !(challenged.out / "job.json").exists()?
  assert [line for line in requests(challenged)? if line == "query PolarisProfilePostsQuery first"] == []
}

proc waiting(b: Bench) -> Result[ProcessHandle, Error] {
  let first: List[Any] = [image_node("w1", "alice", "https://cdn/w1.jpg", null)]
  let second: List[Any] = [image_node("w2", "alice", "https://cdn/w2.jpg", null)]
  let _ = set_profile_posts(b, "first", first, true, "page2")?
  let _ = set_profile_posts(b, "page2", second, false, null)?
  fsutil.write_atomic_text(b.scenario / "profile-posts/page2.faults", "hang\n")?
  let handle = process.spawn_duplex(plan(b, ["scan", "@alice"]), 120s)?
  for _ in range(400) {
    let lines = requests(b)?
    return handle when "query PolarisProfilePostsQuery page2" in lines
    time.sleep(50ms)
  }
  fail "the scan never asked for the second page"
}

test interrupt_saves_progress_and_resume_continues { |ctx|
  let b = bench(ctx, "")?
  let handle = waiting(b)?
  process.kill_group(handle.pid, signal: "INT")
  let ended = wait handle?
  assert ended.signaled()
  assert ended.signal_number()? == 2
  assert !(b.out / "job.json").exists()?
  let db = sqlite.open(b.out / "archive.db")?
  let posts = db.query("SELECT shortcode FROM posts")?.rows
  assert posts.len() == 1 and posts[0][0].require(Str)? == "w1"
  let state = db.query("SELECT cursor, complete FROM collections WHERE key = 'alice'")?.rows[0]
  assert state[0].require(Str?)? == "page2" and state[1].require(Int)? == 0
  let _ = db.close()
  let _ = clear_requests(b)?
  fsutil.remove_if_exists(b.scenario / "profile-posts/page2.faults")?
  let resumed = go(b, ["scan", "@alice"])?
  assert resumed.code == 0, resumed.err
  assert "query PolarisProfilePostsQuery page2" in requests(b)?
}

test a_terminated_scan_keeps_its_page_and_ends_by_that_signal { |ctx|
  let b = bench(ctx, "")?
  let handle = waiting(b)?
  process.kill(handle.pid, "TERM")
  let ended = wait handle?
  assert ended.signaled() and ended.signal_number()? == 15
  let db = sqlite.open(b.out / "archive.db")?
  assert db.query("SELECT cursor FROM collections WHERE key = 'alice'")?.rows[0][0].require(Str)? == "page2"
  let _ = db.close()
}

test an_archive_bound_during_sign_in_refuses_the_other_account { |ctx|
  let b = bench(ctx, "")?
  fsutil.write_atomic_text(b.scenario / "viewer", "owner-A\n")?
  fsutil.write_atomic_text(b.scenario / "hold", "")?
  let first = process.spawn_duplex(plan(b, ["scan", "--saved"]), 120s)?
  let held = b.scenario / "held"
  for _ in range(400) {
    break when held.exists()?
    time.sleep(50ms)
  }
  assert held.exists()?
  fsutil.write_atomic_text(b.scenario / "viewer", "owner-B\n")?
  let second = go(b, ["scan", "--saved"])?
  assert second.code == 0, second.err
  let before = (b.out / "archive.db").read_bytes()?
  held.remove()?
  let refused = wait first?
  assert refused.exit_code()? == 2
  assert (b.out / "archive.db").read_bytes()? == before
}

test second_ctrl_c_ends_at_once { |ctx|
  let b = bench(ctx, "")?
  let handle = waiting(b)?
  let began = time.now()
  process.kill_group(handle.pid, signal: "INT")
  while true {
    let line = handle.read_stderr(65536, timeout: 10s)?
    break when line == null or "Ctrl-C again to force exit" in (line ?? b"").decode_lossy()
  }
  let _ = process.kill_group(handle.pid, signal: "INT")
  assert (wait handle?).signaled()
  assert time.now() - began < 10000
}

test a_running_scan_locks_the_archive_and_survives_a_kill { |ctx|
  let b = bench(ctx, "")?
  let handle = waiting(b)?
  let competing = go(b, ["scan", "@alice"])?
  assert competing.code == 1, competing.out + competing.err
  assert "Cannot lock the Instagram archive" in competing.err, competing.err
  process.kill_group(handle.pid, signal: "KILL")
  let _ = wait handle?
  assert !(b.out / "job.json").exists()?
  let _ = clear_requests(b)?
  fsutil.remove_if_exists(b.scenario / "profile-posts/page2.faults")?
  let resumed = go(b, ["scan", "@alice"])?
  assert resumed.code == 0, resumed.err
  assert "query PolarisProfilePostsQuery page2" in requests(b)?
  let db = sqlite.open(b.out / "archive.db")?
  let codes = db.query("SELECT shortcode FROM posts ORDER BY id")?.rows
  assert codes.len() == 2 and codes[0][0].require(Str)? == "w1" and codes[1][0].require(Str)? == "w2"
  let _ = db.close()
}

test update_scans_and_gets_for_saved_collection { |ctx|
  let listener = net.listen("127.0.0.1", 0)?
  let base = f"http://127.0.0.1:{listener.port}"
  let b = bench(ctx, base)?
  let _ = set_saved_codes(b, [])?
  let _ = seed_archive(b, "saved", "account-saved", [plain_post("old", null, "image", null, [media_ref(base + "/old.jpg", "image")])])?
  let files: Map[Str] = {"/old.jpg": "old image"}
  let served = serve(b, listener, files, ["update", "--saved", "--expected-account-id", "fixture-account"])?
  assert served.code == 0, served.err
  assert "update: 0 post(s) recorded, 1 media file(s) downloaded, 0 skipped." in served.out, served.out
  assert (b.out / "@account-saved/media/old.jpg").read_text()? == "old image"
}

test historical_entries_require_verified_owner_and_never_bind_on_reads { |ctx|
  let b = bench(ctx, "")?
  let _ = seed_archive(b, "saved", "account-saved", [plain_post("legacy", null, "image", null, [])])?
  let media_path = b.out / "@account-saved/media/old.jpg"
  fsutil.write_atomic_text(media_path, "fixture-image")?
  fsutil.write_atomic_text(b.scenario / "viewer", "owner-A\n")?
  fsutil.write_atomic_text(b.scenario / "following/first.json", "{\"users\":[],\"next_max_id\":null}")?
  let state_before = (b.out / "@account-saved/state.json").read_text()?
  let records_before = (b.out / "@account-saved/records.jsonl").read_text()?
  let _ = clear_requests(b)?
  let read_only = go(b, ["following"])?
  assert read_only.code == 0, read_only.out + read_only.err
  assert "fetch following first" in requests(b)?
  assert !(b.out / "archive.db").exists()?
  let _ = clear_requests(b)?
  let refused = go(b, ["scan", "--saved"])?
  assert refused.code == 2 and "predates account ownership" in refused.err, refused.out + refused.err
  assert requests(b)? == []
  assert !(b.out / "archive.db").exists()?
  let _ = clear_requests(b)?
  fsutil.write_atomic_text(b.scenario / "viewer", "owner-B\n")?
  let wrong = go(b, ["scan", "--saved", "--expected-account-id", "owner-A"])?
  assert wrong.code == 2, wrong.out + wrong.err
  assert "expects Instagram account owner-A but received owner-B" in wrong.err, wrong.err
  assert !(b.out / "archive.db").exists()?
  fsutil.write_atomic_text(b.scenario / "viewer", "owner-A\n")?
  fsutil.write_atomic_text(b.scenario / "saved/codes.txt", "legacy\nnew\n")?
  let accepted = go(b, ["scan", "--saved", "--expected-account-id", "owner-A"])?
  assert accepted.code == 0, accepted.out + accepted.err
  let db = sqlite.open(b.out / "archive.db")?
  assert db.query("PRAGMA user_version")?.rows[0][0].require(Int)? == 2
  assert db.query("SELECT account_id FROM archive_identity")?.rows[0][0].require(Str)? == "owner-A"
  let codes = db.query("SELECT shortcode FROM posts WHERE collection = 'account-saved' ORDER BY id")?.rows
  assert codes.len() == 2 and codes[0][0].require(Str)? == "legacy" and codes[1][0].require(Str)? == "new"
  let _ = db.close()
  assert (b.out / "@account-saved/state.json").read_text()? == state_before
  assert (b.out / "@account-saved/records.jsonl").read_text()? == records_before
  assert media_path.read_text()? == "fixture-image"
}

test unflattened_orphan_and_ambiguous_legacy_entries_are_refused { |ctx|
  for relative in ["ig-legacy/collections/saved/media/old.jpg", "collections/saved/media/old.jpg", "@orphan/media/old.jpg"] {
    let b = bench(ctx, "")?
    let marker = b.out / relative
    fsutil.write_atomic_text(marker, "fixture-image")?
    let _ = clear_requests(b)?
    let ran = go(b, ["scan", "--saved"])?
    assert ran.code == 2 and "predates account ownership" in ran.err, relative + ": " + ran.out + ran.err
    assert requests(b)? == []
    assert !(b.out / "archive.db").exists()?
    assert marker.read_text()? == "fixture-image"
  }
  let target = test.temp_dir(ctx)? / "historical"
  fsutil.write_atomic_text(target / "media/owner.jpg", "fixture-image")?
  for marker in ["symlink", "dangling", "file"] {
    let b = bench(ctx, "")?
    b.out.mkdir()?
    let link = b.out / "@account-saved"
    if marker == "symlink" { fs.symlink(target, link)? } else if marker == "dangling" { fs.symlink(b.dir / "absent", link)? } else { fsutil.write_atomic_text(link, "legacy marker")? }
    let _ = clear_requests(b)?
    let ran = go(b, ["scan", "--saved"])?
    assert ran.code == 2 and "predates account ownership" in ran.err, marker + ": " + ran.out + ran.err
    assert requests(b)? == []
    assert !(b.out / "archive.db").exists()?
    assert (target / "media/owner.jpg").read_text()? == "fixture-image"
    if marker == "file" { assert link.read_text()? == "legacy marker" } else { assert fs.stat(link, follow_symlinks: false)?.kind == "symlink" }
  }
}

test nonregular_database_leaf_is_refused_before_connect { |ctx|
  for marker in ["symlink", "dangling", "directory"] {
    let b = bench(ctx, "")?
    let target = b.dir / "other.db"
    fsutil.write_atomic_text(target, "not sqlite")?
    b.out.mkdir()?
    let leaf = b.out / "archive.db"
    if marker == "symlink" { fs.symlink(target, leaf)? } else if marker == "dangling" { fs.symlink(b.dir / "absent.db", leaf)? } else { leaf.mkdir()? }
    let _ = clear_requests(b)?
    let ran = go(b, ["scan", "--saved"])?
    assert ran.code == 1, marker + ": " + ran.out + ran.err
    assert "must be a regular file" in ran.err, ran.err
    assert requests(b)? == []
    assert target.read_text()? == "not sqlite"
    if marker == "directory" { assert fs.stat(leaf, follow_symlinks: false)?.kind == "dir" } else { assert fs.stat(leaf, follow_symlinks: false)?.kind == "symlink" }
  }
}

proc make_fifo(path: Path) -> Result[Unit, Error] {
  let got = process.capture(process.command_argv("mkfifo", ["mkfifo", path.display()], timeout: 5s))?
  if !got.status.ok { fail got.stderr.decode_lossy() }
  Ok(())
}

test ambiguous_job_markers_are_refused_without_reading_or_connecting { |ctx|
  let fifo_bench = bench(ctx, "")?
  fifo_bench.out.mkdir()?
  let fifo_marker = fifo_bench.out / "job.json"
  make_fifo(fifo_marker)?
  let _ = clear_requests(fifo_bench)?
  let historical = go(fifo_bench, ["scan", "--saved"])?
  assert historical.code == 2 and "predates account ownership" in historical.err, historical.out + historical.err
  let expected = go(fifo_bench, ["scan", "--saved", "--expected-account-id", "owner-A"])?
  assert expected.code == 2 and "parked job must be a regular file" in expected.err, expected.out + expected.err
  let following = go(fifo_bench, ["following"])?
  assert following.code == 2 and "parked job must be a regular file" in following.err, following.out + following.err
  assert requests(fifo_bench)? == [] and !(fifo_bench.out / "archive.db").exists()?
  assert fs.stat(fifo_marker, follow_symlinks: false)?.kind != "file"
  let symlink_bench = bench(ctx, "")?
  let target = symlink_bench.dir / "outside"
  fsutil.write_atomic_text(target, "not a parked job")?
  symlink_bench.out.mkdir()?
  let link = symlink_bench.out / "job.json"
  fs.symlink(target, link)?
  let _ = clear_requests(symlink_bench)?
  let no_owner = go(symlink_bench, ["scan", "--saved"])?
  assert no_owner.code == 2 and "predates account ownership" in no_owner.err, no_owner.out + no_owner.err
  let with_owner = go(symlink_bench, ["scan", "--saved", "--expected-account-id", "owner-A"])?
  assert with_owner.code == 2 and "parked job must be a regular file" in with_owner.err, with_owner.out + with_owner.err
  let list = go(symlink_bench, ["following"])?
  assert list.code == 2 and "parked job must be a regular file" in list.err, list.out + list.err
  assert requests(symlink_bench)? == []
  assert target.read_text()? == "not a parked job"
  assert fs.stat(link, follow_symlinks: false)?.kind == "symlink"
  let parked_bench = bench(ctx, "")?
  parked_bench.out.mkdir()?
  let parked_json = "{\"reason\":\"auth\",\"message\":\"fixture\",\"operation\":\"saved\",\"collection\":\"account-saved\",\"lastCompleted\":null,\"parkedAt\":\"2026-11-25T00:00:00Z\"}"
  fsutil.write_atomic_text(parked_bench.out / "job.json", parked_json)?
  let _ = clear_requests(parked_bench)?
  let blocked = go(parked_bench, ["scan", "--saved", "--expected-account-id", "owner-A"])?
  assert blocked.code == 1 and "No work was started. Pass --resume" in blocked.err, blocked.out + blocked.err
  assert requests(parked_bench)? == [] and !(parked_bench.out / "archive.db").exists()?
  assert (parked_bench.out / "job.json").read_text()? == parked_json
  fsutil.write_atomic_text(parked_bench.scenario / "saved/codes.txt", "a\n")?
  fsutil.write_atomic_text(parked_bench.scenario / "viewer", "owner-A\n")?
  let resumed = go(parked_bench, ["scan", "--saved", "--expected-account-id", "owner-A", "--resume"])?
  assert resumed.code == 0, resumed.err
  let db = sqlite.open(parked_bench.out / "archive.db")?
  assert db.query("SELECT shortcode FROM posts")?.rows[0][0].require(Str)? == "a"
  let _ = db.close()
  assert !(parked_bench.out / "job.json").exists()?
}

test symlinked_root_and_empty_v1_binding_only_on_write { |ctx|
  let b = bench(ctx, "")?
  fsutil.write_atomic_text(b.scenario / "viewer", "owner-A\n")?
  fsutil.write_atomic_text(b.scenario / "saved/codes.txt", "a\n")?
  let actual = b.dir / "actual-archive"
  actual.mkdir()?
  fs.symlink(actual, b.out)?
  let ran = go(b, ["scan", "--saved"])?
  assert ran.code == 0, ran.err
  assert fs.stat(b.out, follow_symlinks: false)?.kind == "symlink"
  assert (actual / "archive.db").exists()?
  let db = sqlite.open(actual / "archive.db")?
  assert db.query("PRAGMA user_version")?.rows[0][0].require(Int)? == 2
  assert db.query("SELECT account_id FROM archive_identity")?.rows[0][0].require(Str)? == "owner-A"
  assert db.query("SELECT shortcode FROM posts")?.rows[0][0].require(Str)? == "a"
  let _ = db.close()
  let empty = bench(ctx, "")?
  fsutil.write_atomic_text(empty.scenario / "viewer", "owner-A\n")?
  fsutil.write_atomic_text(empty.scenario / "following/first.json", "{\"users\":[],\"next_max_id\":null}")?
  assert go(empty, ["info"])?.code == 0
  let db_path = empty.out / "archive.db"
  let before = db_path.read_bytes()?
  let info_db = sqlite.open(db_path)?
  assert info_db.query("PRAGMA user_version")?.rows[0][0].require(Int)? == 1
  assert info_db.query("SELECT name FROM sqlite_schema WHERE name = 'archive_identity'")?.rows.is_empty()
  let _ = info_db.close()
  let follow = go(empty, ["following", "--expected-account-id", "owner-A"])?
  assert follow.code == 0, follow.err
  assert db_path.read_bytes()? == before
  fsutil.write_atomic_text(empty.scenario / "saved/codes.txt", "b\n")?
  let bound = go(empty, ["scan", "--saved", "--expected-account-id", "owner-A"])?
  assert bound.code == 0, bound.err
  let db2 = sqlite.open(db_path)?
  assert db2.query("PRAGMA user_version")?.rows[0][0].require(Int)? == 2
  assert db2.query("SELECT account_id FROM archive_identity")?.rows[0][0].require(Str)? == "owner-A"
  assert db2.query("SELECT shortcode FROM posts")?.rows[0][0].require(Str)? == "b"
  let _ = db2.close()
}

test owned_schema_conflicts_and_malformed_identity_refuse_writes { |ctx|
  let b = bench(ctx, "")?
  fsutil.write_atomic_text(b.scenario / "viewer", "owner-A\n")?
  fsutil.write_atomic_text(b.scenario / "saved/codes.txt", "a\n")?
  assert go(b, ["scan", "--saved"])?.code == 0
  let db_path = b.out / "archive.db"
  let owned = db_path.read_bytes()?
  let _ = clear_requests(b)?
  let explicit = go(b, ["scan", "--saved", "--expected-account-id", "owner-B"])?
  assert explicit.code == 2 and "expects Instagram account owner-A but received owner-B" in explicit.err, explicit.out + explicit.err
  assert requests(b)? == [] and db_path.read_bytes()? == owned
  fsutil.write_atomic_text(b.scenario / "viewer", "owner-B\n")?
  let _ = clear_requests(b)?
  let changed = go(b, ["scan", "--saved"])?
  assert changed.code == 2 and "expects Instagram account owner-A but received owner-B" in changed.err, changed.out + changed.err
  let changed_requests = requests(b)?
  assert [line for line in changed_requests if "saved/all-posts" in line].is_empty(), json.encode(changed_requests)?
  assert db_path.read_bytes()? == owned
  fsutil.write_atomic_text(b.scenario / "viewer", "owner-A\n")?
  fsutil.write_atomic_text(b.scenario / "saved/codes.txt", "a\nb\n")?
  let matching = go(b, ["scan", "--saved"])?
  assert matching.code == 0, matching.err
  let db = sqlite.open(db_path)?
  assert db.query("SELECT COUNT(*) FROM posts")?.rows[0][0].require(Int)? == 2
  let _ = db.close()
  let raw = sqlite.open(db_path)?
  let _ = raw.execute("DELETE FROM archive_identity")?
  let _ = raw.close()
  let malformed = db_path.read_bytes()?
  let _ = clear_requests(b)?
  let refused = go(b, ["scan", "--saved"])?
  assert refused.code == 1 and "Invalid Instagram archive account identity" in refused.err, refused.out + refused.err
  assert requests(b)? == [] and db_path.read_bytes()? == malformed
  let wrong_new = bench(ctx, "")?
  fsutil.write_atomic_text(wrong_new.scenario / "viewer", "owner-B\n")?
  let _ = clear_requests(wrong_new)?
  let absent = go(wrong_new, ["scan", "--saved", "--expected-account-id", "owner-A"])?
  assert absent.code == 2 and "expects Instagram account owner-A but received owner-B" in absent.err, absent.out + absent.err
  assert !wrong_new.out.exists()?
}

proc write_traffic(b: Bench, kind: Str, entries: List[Any]) -> Result[Unit, Error] {
  let dir = b.scenario / "traffic"
  dir.mkdir()?
  fsutil.write_atomic_text(dir / (kind + ".json"), json.encode(entries)?)?
}

test capture_skips_another_query_and_finds_the_navigation_query { |ctx|
  let b = bench(ctx, "")?
  let other: Map[Any] = {path: "/api/graphql", status: 200, request_body: "variables=%7B%22x%22%3A1%7D&fb_api_req_friendly_name=PolarisSomeOtherQuery", body: "", headers: {}}
  let wanted: Map[Any] = {path: "/api/graphql", status: 200, request_body: form_body("PolarisProfilePostsQuery")?, body: "", headers: {}}
  write_traffic(b, "profile", [other, wanted])?
  let ran = go(b, ["scan", "@alice"])?
  assert ran.code == 0, ran.out + ran.err
  assert "scan: 3 post(s) recorded" in ran.out, ran.out
  assert requests(b)? == ["navigate /", "navigate /alice/", "query PolarisProfilePostsQuery first"], json.encode(requests(b)?)?
  let db = sqlite.open(b.out / "archive.db")?
  assert db.query("SELECT COUNT(*) FROM posts")?.rows[0][0].require(Int)? == 3
  let _ = db.close()
}

test capture_reports_missing_query_bad_forms_and_checkpoint_while_waiting { |ctx|
  for {body, message} in [
    {body: "doc_id=111&fb_api_req_friendly_name=PolarisProfilePostsQuery", message: "Query was missing doc_id or variables."},
    {body: "variables=%7B%7D&fb_api_req_friendly_name=PolarisProfilePostsQuery", message: "Query was missing doc_id or variables."},
    {body: "doc_id=111&variables=not-json&fb_api_req_friendly_name=PolarisProfilePostsQuery", message: "Query variables were not JSON."},
    {body: "doc_id=111&variables=%5B%5D&fb_api_req_friendly_name=PolarisProfilePostsQuery", message: "Query variables were not an object."},
  ] {
    let fresh = bench(ctx, "")?
    let entry: Map[Any] = {path: "/api/graphql", status: 200, request_body: body, body: "", headers: {}}
    write_traffic(fresh, "profile", [entry])?
    let ran = go(fresh, ["scan", "@alice"])?
    assert ran.code == 3, message + ": " + ran.out + ran.err
    assert message in ran.err, message + ": " + ran.err
    let marker = (fresh.out / "job.json").read_text()?
    assert "\"reason\": \"unrecognized\"" in marker and "\"operation\": \"profile.posts\"" in marker, marker
    assert [line for line in requests(fresh)? if line.starts_with("query ")] == []
  }
  let missing = bench(ctx, "")?
  write_traffic(missing, "profile", [])?
  let ran = go(missing, ["scan", "@alice"])?
  assert ran.code == 3, ran.out + ran.err
  assert "The page did not issue PolarisProfilePostsQuery." in ran.err, ran.err
  let marker = (missing.out / "job.json").read_text()?
  assert "\"reason\": \"unrecognized\"" in marker and "\"operation\": \"profile.posts\"" in marker, marker
  assert requests(missing)? == ["navigate /", "navigate /alice/"], json.encode(requests(missing)?)?
  let checkpoint = bench(ctx, "")?
  write_traffic(checkpoint, "profile", [])?
  fsutil.write_atomic_text(checkpoint.scenario / "page-text", "Please complete the security check.")?
  let stopped = go(checkpoint, ["scan", "@alice"])?
  assert stopped.code == 3, stopped.out + stopped.err
  assert "Instagram job parked: Instagram presented a security checkpoint." in stopped.err, stopped.err
  let checkpoint_marker = (checkpoint.out / "job.json").read_text()?
  assert "\"reason\": \"checkpoint\"" in checkpoint_marker and "\"operation\": \"profile.posts\"" in checkpoint_marker, checkpoint_marker
  assert [line for line in requests(checkpoint)? if line.starts_with("query ")] == []
}

test capture_later_page_401_and_429_keep_cursor_and_resume { |ctx|
  for {status, reason, message} in [
    {status: "401", reason: "auth", message: "Instagram rejected the session for profile.posts."},
    {status: "429", reason: "rate_limit", message: "Instagram rate limited profile.posts. Retry after 60s."},
  ] {
    let b = bench(ctx, "")?
    let first: List[Any] = [image_node("p1", "alice", "https://cdn/p1.jpg", "one")]
    let second: List[Any] = [image_node("p2", "alice", "https://cdn/p2.jpg", "two")]
    let _ = set_profile_posts(b, "first", first, true, "page2")?
    let _ = set_profile_posts(b, "page2", second, false, null)?
    fsutil.write_atomic_text(b.scenario / "profile-posts/page2.faults", status + "\n")?
    let ran = go(b, ["scan", "@alice"])?
    assert ran.code == 3, status + ": " + ran.out + ran.err
    assert message in ran.err, status + ": " + ran.err
    let marker = model.object(json.decode((b.out / "job.json").read_text()?)?)
    assert model.as_text(json.get(marker, ["reason"], null)) == reason
    assert model.as_text(json.get(marker, ["operation"], null)) == "profile.posts"
    assert model.as_text(json.get(marker, ["collection"], null)) == "alice"
    assert model.as_text(json.get(marker, ["lastCompleted"], null)) == "p1"
    let db = sqlite.open(b.out / "archive.db")?
    let state = db.query("SELECT cursor, complete FROM collections WHERE key = 'alice'")?.rows[0]
    assert state[0].require(Str?)? == "page2" and state[1].require(Int)? == 0
    let codes = db.query("SELECT shortcode FROM posts")?.rows
    assert codes.len() == 1 and codes[0][0].require(Str)? == "p1"
    let _ = db.close()
    let reqs = requests(b)?
    assert [line for line in reqs if line == "query PolarisProfilePostsQuery first"].len() == 1, json.encode(reqs)?
    assert [line for line in reqs if line == "query PolarisProfilePostsQuery page2"].len() == 1, json.encode(reqs)?
    fsutil.remove_if_exists(b.scenario / "profile-posts/page2.faults")?
    let _ = clear_requests(b)?
    let resumed = go(b, ["scan", "@alice", "--resume"])?
    assert resumed.code == 0, resumed.err
    assert !(b.out / "job.json").exists()?
    let resumed_reqs = requests(b)?
    assert "query PolarisProfilePostsQuery first" not in resumed_reqs, json.encode(resumed_reqs)?
    assert "query PolarisProfilePostsQuery page2" in resumed_reqs, json.encode(resumed_reqs)?
    let db2 = sqlite.open(b.out / "archive.db")?
    let after = db2.query("SELECT shortcode FROM posts ORDER BY id")?.rows
    assert after.len() == 2 and after[1][0].require(Str)? == "p2"
    assert db2.query("SELECT complete FROM collections WHERE key = 'alice'")?.rows[0][0].require(Int)? == 1
    let _ = db2.close()
  }
}

const REAL_CAPTURE_SERVER_JS = r"""
const http = require("node:http");
const fs = require("node:fs");
const portFile = process.argv[1];
const logFile = process.argv[2];
const payload = { status: 200, data: { xdt_api__v1__feed__user_timeline_graphql_connection: { edges: [{ node: { code: "loop1", user: { username: "alice" }, caption: { text: "from chromium" }, image_versions2: { candidates: [{ url: "https://cdn/loop1.jpg", width: 10, height: 10 }] } } }], page_info: { has_next_page: false, end_cursor: null } } }, errors: [], errorSummary: null };
const page = '<!doctype html><html><body><script>window.require=function(name){if(name==="DTSGInitData")return {token:"dtsg"};if(name==="LSD")return {token:"lsd"};return null;};fetch("/api/graphql",{method:"POST",credentials:"include",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({doc_id:"111",variables:"{}",fb_api_req_friendly_name:"PolarisProfilePostsQuery"}).toString()});</script>loop page</body></html>';
const root = '<!doctype html><html><body>root</body></html>';
const cookies = ["ds_user_id=fixture-account; Path=/", "sessionid=session-token; Path=/", "csrftoken=csrf-token; Path=/"];
const server = http.createServer((req, res) => {
  const path = req.url.split("?")[0];
  if (req.method === "POST" && path === "/api/graphql") {
    let body = "";
    req.on("data", chunk => { body += chunk; });
    req.on("end", () => {
      const params = new URLSearchParams(body);
      fs.appendFileSync(logFile, JSON.stringify({ friendly: params.get("fb_api_req_friendly_name"), doc_id: params.get("doc_id"), variables: params.get("variables") }) + "\n");
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(payload));
    });
    return;
  }
  if (path === "/alice/" || path === "/alice") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "set-cookie": cookies });
    res.end(page);
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8", "set-cookie": cookies });
  res.end(root);
});
server.listen(0, "127.0.0.1", () => fs.writeFileSync(portFile, String(server.address().port) + "\n"));
"""

proc wait_for_file(path: Path, deadline_ms: Int = 15000) -> Result[Str, Error] {
  let deadline = time.now() + deadline_ms
  while time.now() < deadline {
    if path.exists()? {
      let text = path.read_text()?.trim()
      if text != "" { return text }
    }
    time.sleep(time.millis(20))
  }
  fail f"Timed out waiting for {path.display()}"
}

test capture_profile_query_in_real_chromium_through_shadowdriver { |ctx|
  let binary = e"SHADOWDRIVER_CHROMIUM_BINARY" ?? ""
  if binary == "" {
    return test.skip("Set SHADOWDRIVER_CHROMIUM_BINARY to a Chromium executable to run the real shadowdriver-tab capture test.")
  }
  let binary_exists = match fp"{binary}".is_file() {
    Ok(found) => found
    Err(_) => false
  }
  if !binary_exists {
    return test.skip(f"SHADOWDRIVER_CHROMIUM_BINARY is not an executable file: {binary}")
  }
  let driver = match browser.driver() {
    Ok(found) => found
    Err(error) => { return test.skip(f"shadowdriver-tab is not configured: {error.message}") }
  }
  let help = process.capture(process.command_argv(driver, [driver.display(), "--help"], timeout: 5s))?
  if !help.status.ok or !("request_body" in help.stdout.decode_lossy()) {
    return test.skip("shadowdriver-tab does not support response request_body; install the updated driver.")
  }
  let dir = test.temp_dir(ctx)?
  let port_file = dir / "port"
  let log_file = dir / "log"
  let server_pid = process.spawn(process.command_argv("node", ["node", "-e", REAL_CAPTURE_SERVER_JS, port_file.display(), log_file.display()], detach: true))?.pid
  var chrome_pid: Int? = null
  let outcome: Result[Unit, Error] = try {
    let port = wait_for_file(port_file)?
    let origin = f"http://127.0.0.1:{port}"
    let profile = dir / "profile"
    profile.mkdir()?
    let chrome = process.spawn(process.command_argv(binary, [
      binary, "--headless", "--remote-debugging-port=0",
      f"--user-data-dir={profile.display()}", "--use-mock-keychain", "--password-store=basic",
      "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
      "--disable-component-update", "--disable-sync", "about:blank",
    ], detach: true))?
    chrome_pid = chrome.pid
    let active = wait_for_file(profile / "DevToolsActivePort")?
    let cdp_port = active.split("\n")[0].trim()
    let cdp_url = f"http://127.0.0.1:{cdp_port}"
    let out = dir / "archive"
    let ran = env ({INSTAGRAM_ARCHIVE_ORIGIN: origin}) {
      support.run_main(ctx, ["scan", "@alice", "--cdp-url", cdp_url, "--out", out.display()])?
    }
    assert ran.code == 0, ran.err
    let db = sqlite.open(out / "archive.db")?
    let saved = db.query("SELECT shortcode FROM membership")?.rows
    let _ = db.close()
    assert saved.len() == 1 and saved[0][0].require(Str)? == "loop1"
    let logs = log_file.read_lines()?
    assert logs.len() >= 2, json.encode(logs)?
    let first_log = model.object(json.decode(logs[0])?)
    let second_log = model.object(json.decode(logs[1])?)
    assert model.as_text(json.get(first_log, ["friendly"], null)) == "PolarisProfilePostsQuery", json.encode(logs)?
    assert model.as_text(json.get(first_log, ["doc_id"], null)) == "111", json.encode(logs)?
    assert model.as_text(json.get(first_log, ["variables"], null)) == "{}"
    assert model.as_text(json.get(second_log, ["friendly"], null)) == "PolarisProfilePostsQuery"
    let vars_text = model.as_text(json.get(second_log, ["variables"], null)) ?? ""
    assert "alice" in vars_text, vars_text
    Ok(())
  }
  if let pid = chrome_pid { let _ = process.kill(pid, "TERM") }
  let _ = process.kill(server_pid, "TERM")
  time.sleep(200ms)
  outcome
}

test video_mux_merges_tracks_and_overwrites_output { |ctx|
  let dir = test.temp_dir(ctx)?
  let audio = dir / "audio.m4a"
  let made_audio = process.capture(process.command_argv("ffmpeg", ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.4", "-c:a", "aac", audio.display()], timeout: 30s))?
  assert made_audio.status.ok, made_audio.stderr.decode_lossy()
  let png = support.repo(ctx)? / "extension-suite/src/icons/128.png"
  let video_part = dir / "video.mp4"
  let made_video = process.capture(process.command_argv("ffmpeg", ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-loop", "1", "-i", png.display(), "-t", "0.4", "-c:v", "libx265", "-pix_fmt", "yuv420p", video_part.display()], timeout: 30s))?
  assert made_video.status.ok, made_video.stderr.decode_lossy()
  let output = dir / "merged.mp4"
  let merged = video.mux_video_audio(video_part, audio, output)?
  assert json.get(merged, ["ok"], false) == true, json.encode(merged)?
  assert output.exists()? and fs.stat(output)?.size > 0
  assert !(dir / "merged.mp4.mux.part").exists()?
  let again = video.mux_video_audio(video_part, audio, output)?
  assert json.get(again, ["ok"], false) == true, json.encode(again)?
  assert output.exists()? and fs.stat(output)?.size > 0
  assert !(dir / "merged.mp4.mux.part").exists()?
  let broken_video = dir / "broken.mp4"
  fsutil.write_atomic_text(broken_video, "not a video")?
  let broken_output = dir / "broken-out.mp4"
  let failed = video.mux_video_audio(broken_video, audio, broken_output)?
  assert json.get(failed, ["ok"], false) == false
  assert !broken_output.exists()? and !(dir / "broken-out.mp4.mux.part").exists()?
}
