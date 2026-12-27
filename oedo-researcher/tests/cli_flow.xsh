use fsutil
use store
use support

type Bench = {dir: Path, home: Path, xsh: Path, scenario: Path, out: Path, driver: Path}
type Served = {code: Int, out: Str, err: Str, asked: List[Str]}
type Ran = {code: Int, out: Str, err: Str}

proc form_body(friendly: Str, doc_id: Str, variables: Str) -> Str {
  "doc_id=" + doc_id + "&fb_api_req_friendly_name=" + friendly + "&variables=" + fsutil.encode_uri_component(variables)
}

proc write_json(path: Path, value: Any) -> Result[Unit, Error] {
  path.parent().mkdir()?
  fsutil.write_atomic_text(path, json.encode(value)?)?
  Ok(())
}

proc write_traffic(b: Bench, kind: Str, entries: List[Any]) -> Result[Unit, Error] {
  write_json(b.scenario / "traffic" / (kind + ".json"), entries)
}

proc traffic_entries(friendly: Str, doc_id: Str, variables: Str) -> List[Any] {
  let entry: Map[Any] = {path: "/api/graphql", status: 200, request_body: form_body(friendly, doc_id, variables), body: "", headers: {}}
  [entry]
}

proc bench(ctx: TestContext) -> Result[Bench, Error] {
  let dir = test.temp_dir(ctx)?
  let home = support.home(ctx)?
  let scenario = dir / "scenario"
  scenario.mkdir()?
  let out = dir / "out"
  let driver = support.driver_script(ctx, dir)?
  fsutil.write_atomic_text(scenario / "viewer", "fixture-account\n")?
  var search_entries: List[Any] = []
  search_entries += traffic_entries("PolarisKeywordSearchExplorePageRelayQuery", "111", "{\"first\":24}")
  search_entries += traffic_entries("PolarisKeywordSearchExplorePageRelayPaginationQuery", "112", "{\"first\":24}")
  write_traffic(Bench(dir: dir, home: home, xsh: support.xsh_binary(ctx)?, scenario: scenario, out: out, driver: driver), "search", search_entries)?
  var profile_entries: List[Any] = []
  profile_entries += traffic_entries("PolarisProfilePostsQuery", "221", "{\"first\":12,\"username\":\"oedo\"}")
  profile_entries += traffic_entries("PolarisProfilePageContentQuery", "222", "{\"first\":24,\"username\":\"oedo\"}")
  write_traffic(Bench(dir: dir, home: home, xsh: support.xsh_binary(ctx)?, scenario: scenario, out: out, driver: driver), "profile", profile_entries)?
  let profile_input = support.recorded(ctx, "profile-edges-input.json")?
  fsutil.write_atomic_text(scenario / "profile-details" / "first.json", "{\"data\":" + profile_input.trim() + "}")?
  Bench(dir: dir, home: home, xsh: support.xsh_binary(ctx)?, scenario: scenario, out: out, driver: driver)
}

proc plan(b: Bench, words: List[Str], fast: Bool) -> Command {
  let script = if fast { b.home / "fixtures/fast.xsh" } else { b.home / "main.xsh" }
  var full: List[Str] = [@words]
  if !fast { full += ["--pause-ms", "0"] }
  full += ["--out", b.out.display(), "--cdp-url", b.scenario.display()]
  let argv = [b.xsh.display(), script.display(), @full]
  process.command_argv(b.xsh, argv, env: {
    XSH_MODULE_PATH: b.home.display(),
    INSTAGRAM_ARCHIVE_SHADOWDRIVER: b.driver.display(),
  })
}

proc go(b: Bench, words: List[Str]) -> Result[Ran, Error] {
  let got = process.capture(plan(b, words, true))?
  Ran(code: got.status.exit_code() ?? 255, out: got.stdout.decode_lossy(), err: got.stderr.decode_lossy())
}

proc go_main(b: Bench, words: List[Str]) -> Result[Ran, Error] {
  let got = process.capture(plan(b, words, false))?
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

proc count_lines(lines: List[Str], needle: Str) -> Int {
  var count = 0
  for line in lines {
    if needle in line { count += 1 }
  }
  count
}

proc image_item(code: Str, pk: Str, username: Str, full_name: Str, caption: Str, url: Str) -> Map[Any] {
  let candidates: List[Any] = [{url: url, width: 10, height: 10}]
  let user: Map[Any] = {pk: pk, username: username, full_name: full_name, is_verified: false}
  let node: Map[Any] = {
    pk: pk,
    code: code,
    media_type: 1,
    user: user,
    caption: {text: caption},
    taken_at: 1700000000,
    like_count: 5,
    comment_count: 1,
    image_versions2: {candidates: candidates},
  }
  node
}

proc video_item(code: Str, pk: Str, username: Str, caption: Str, url: Str) -> Map[Any] {
  let candidates: List[Any] = [{url: url, width: 10, height: 10}]
  let user: Map[Any] = {pk: pk, username: username, full_name: username, is_verified: false}
  let node: Map[Any] = {
    pk: pk,
    code: code,
    media_type: 2,
    product_type: "clips",
    user: user,
    caption: {text: caption},
    image_versions2: {candidates: candidates},
  }
  node
}

proc search_payload(items: List[Any], has_next: Bool, cursor: Str?) -> Map[Any] {
  var info: Map[Any] = {has_next_page: has_next}
  if cursor == null { info["end_cursor"] = null } else { info["end_cursor"] = cursor? }
  let node: Map[Any] = {items: items}
  let edge: Map[Any] = {node: node}
  let connection: Map[Any] = {edges: [edge], page_info: info}
  let data: Map[Any] = {xdt_fbsearch__top_serp_graphql: connection}
  let payload: Map[Any] = {data: data, errors: [], errorSummary: null}
  payload
}

proc set_search_page(b: Bench, key: Str, items: List[Any], has_next: Bool, cursor: Str?) -> Result[Unit, Error] {
  write_json(b.scenario / "keyword-search" / (key + ".json"), search_payload(items, has_next, cursor))
}

proc set_fault(b: Bench, operation: Str, key: Str, lines: List[Str]) -> Result[Unit, Error] {
  let path = b.scenario / operation / (key + ".faults")
  path.parent().mkdir()?
  fsutil.write_atomic_text(path, lines.join("\n") + "\n")?
  Ok(())
}

proc remove_fault(b: Bench, operation: Str, key: Str) -> Result[Unit, Error] {
  fsutil.remove_if_exists(b.scenario / operation / (key + ".faults"))
}

proc timeline_node(code: Str, username: Str, caption: Str, url: Str) -> Map[Any] {
  let node: Map[Any] = {
    pk: "pk-" + code,
    code: code,
    media_type: 1,
    user: {pk: "u-" + username, username: username},
    caption: {text: caption},
    taken_at: 1700000001,
    like_count: 7,
    comment_count: 2,
    image_versions2: {candidates: [{url: url, width: 10, height: 10}]},
  }
  node
}

proc timeline_video(code: Str, username: Str, caption: Str, url: Str) -> Map[Any] {
  let node: Map[Any] = {
    pk: "pk-" + code,
    code: code,
    media_type: 2,
    user: {pk: "u-" + username, username: username},
    caption: {text: caption},
    video_versions: [{url: url, width: 10, height: 10}],
    image_versions2: {candidates: [{url: url, width: 10, height: 10}]},
  }
  node
}

proc profile_posts_payload(nodes: List[Any], has_next: Bool, cursor: Str?) -> Map[Any] {
  var info: Map[Any] = {has_next_page: has_next}
  if cursor == null { info["end_cursor"] = null } else { info["end_cursor"] = cursor? }
  var edges: List[Any] = []
  for node in nodes { edges += [{node: node}] }
  let connection: Map[Any] = {edges: edges, page_info: info}
  let data: Map[Any] = {xdt_api__v1__feed__user_timeline_graphql_connection: connection}
  let payload: Map[Any] = {data: data, errors: [], errorSummary: null}
  payload
}

proc set_profile_posts(b: Bench, key: Str, nodes: List[Any], has_next: Bool, cursor: Str?) -> Result[Unit, Error] {
  write_json(b.scenario / "profile-posts" / (key + ".json"), profile_posts_payload(nodes, has_next, cursor))
}

proc post_script_text(shortcode: Str, urls: List[Str]) -> Result[Str, Error] {
  var slides: List[Any] = []
  for url in urls {
    slides += [{media_type: 1, image_versions2: {candidates: [{url: url, width: 10, height: 10}]}}]
  }
  let item: Map[Any] = {code: shortcode, carousel_media: slides}
  let web: Map[Any] = {items: [item]}
  let data: Map[Any] = {xdt_api__v1__media__shortcode__web_info: web}
  let result: Map[Any] = {result: {data: data}}
  let bbox: Map[Any] = {__bbox: result}
  let inner_require: List[Any] = [null, null, null, [bbox]]
  let outer_bbox: Map[Any] = {__bbox: {require: inner_require}}
  let outer_require: List[Any] = [null, null, null, [outer_bbox]]
  json.encode({require: outer_require})?
}

proc set_post_scripts(b: Bench, shortcode: Str, urls: List[Str]) -> Result[Unit, Error] {
  let script = post_script_text(shortcode, urls)?
  let scripts: List[Any] = ["not json", script]
  write_json(b.scenario / "post-scripts" / (shortcode + ".json"), scripts)
}

proc query_file(b: Bench, lines: List[Str]) -> Result[Path, Error] {
  let path = b.dir / "queries.txt"
  fsutil.write_atomic_text(path, lines.join("\n") + "\n")?
  path
}

proc seed_store(b: Bench) -> Result[store.ResearchStore, Error] {
  store.research_store(b.out.display(), "photos")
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

proc serve(b: Bench, listener: TcpListener, files: Map[Str], words: List[Str], fast: Bool) -> Result[Served, Error] {
  let handle = process.spawn_duplex(plan(b, words, fast), 120s)?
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

test help_usage_and_errors_exit_with_two { |ctx|
  let no_args = support.run_main(ctx, [])?
  assert no_args.code == 0 and no_args.out == support.recorded(ctx, "usage.txt")?, no_args.err
  let help = support.run_main(ctx, ["--help"])?
  assert help.code == 0 and help.out == support.recorded(ctx, "usage.txt")?, help.err
  let sub_help = support.run_main(ctx, ["research", "--help"])?
  assert sub_help.code == 0 and sub_help.out == support.recorded(ctx, "usage.txt")?
  let dir = test.temp_dir(ctx)?
  let out = dir / "out"
  let unknown = support.run_main(ctx, ["bogus", "--out", out.display()])?
  assert unknown.code == 2 and unknown.out == ""
  assert "oedo: unknown command \"bogus\". Try 'dl oedo -h'." in unknown.err, unknown.err
  for pair in [
    {words: ["research", "--bogus"], says: "oedo: Unknown option: --bogus Try 'dl oedo -h'."},
    {words: ["research", "--limit-posts", "0"], says: "oedo: --limit-posts must be a positive integer, got \"0\". Try 'dl oedo -h'."},
    {words: ["research", "--pause-ms=-1"], says: "oedo: --pause-ms must be non-negative, got \"-1\". Try 'dl oedo -h'."},
    {words: ["research", "--max-media-size", "bad"], says: "oedo: invalid --max-media-size: bad. Try 'dl oedo -h'."},
    {words: ["research", "--max-media-size", "99999999999999G"], says: "oedo: invalid --max-media-size: 99999999999999G. Try 'dl oedo -h'."},
    {words: ["research", "--resume=1"], says: "oedo: Option --resume does not take a value Try 'dl oedo -h'."},
    {words: ["research", "--out", "/a", "--out", "/b"], says: "oedo: Repeated option: --out Try 'dl oedo -h'."},
    {words: ["research", "extra"], says: "oedo: Unexpected argument: extra Try 'dl oedo -h'."},
    {words: ["research", "--pause-ms"], says: "oedo: Missing value for --pause-ms Try 'dl oedo -h'."},
    {words: ["repair", "--bogus"], says: "oedo: Unknown option: --bogus Try 'dl oedo -h'."},
  ] {
    let ran = support.run_main(ctx, [@pair.words, "--out", out.display()])?
    assert ran.code == 2, pair.says + ": " + ran.err
    assert ran.out == ""
    assert pair.says in ran.err, ran.err
    assert !out.exists()?
  }
  let queries = dir / "empty-queries.txt"
  fsutil.write_atomic_text(queries, "# only a comment\n\n")?
  let empty = support.run_main(ctx, ["research", "--queries", queries.display(), "--out", out.display()])?
  assert empty.code == 2 and ("oedo: no search queries found in " + queries.display() + ". Try 'dl oedo -h'.") in empty.err, empty.err
  assert !out.exists()?
}

test stats_and_build_without_browser { |ctx|
  let dir = test.temp_dir(ctx)?
  let out = dir / "out"
  let stats = support.run_main(ctx, ["stats", "--out", out.display()])?
  assert stats.code == 0, stats.err
  assert stats.out == "0 post(s), 0 vendor(s) at " + out.display() + "\nphotos: " + store.join_text(out.display(), "photos") + "\n", stats.out
  let built = support.run_main(ctx, ["build", "--out", out.display()])?
  assert built.code == 0, built.err
  assert built.out == "Built " + store.join_text(out.display(), "index.html") + "\n", built.out
  assert (out / "index.html").read_text()? == support.recorded(ctx, "render-empty/index.html")?
  assert (out / "vendors.html").read_text()? == support.recorded(ctx, "render-empty/vendors.html")?
  assert (out / "vendors.md").read_text()? == support.recorded(ctx, "render-empty/vendors.md")?
  assert !(out / "run.lock").exists()?
  let custom = support.run_main(ctx, ["build", "--out", out.display(), "--media-dir", "assets/my photos"])?
  assert custom.code == 0, custom.err
  assert (out / "assets/my photos").is_dir()?
}

proc seed_full_pages(b: Bench, base_url: Str = "https://127.0.0.1:1") -> Result[Unit, Error] {
  let page1: List[Any] = [
    image_item("p1", "u1", "shop_a", "TANKYODO 骨董", "Oedo Antique Market 大江戸骨董市 #骨董市 Loc. B2-7", base_url + "/p1.jpg"),
    image_item("p2", "u2", "shop_b", "古道具 吉川", "古道具 吉川 大江戸骨董市 古道具", base_url + "/p2.jpg"),
  ]
  let page2: List[Any] = [
    image_item("p3", "u1", "shop_a", "TANKYODO 骨董", "Antique dealer at 大江戸骨董市", base_url + "/p3.jpg"),
    video_item("p4", "u4", "video_user", "A reel at the Oedo Antique Market", base_url + "/p4.jpg"),
  ]
  let _ = set_search_page(b, "first", page1, true, "cursor-2")?
  let _ = set_search_page(b, "cursor-2", page2, false, null)?
  Ok(())
}

test full_research_run_and_outputs { |ctx|
  let b = bench(ctx)?
  let _ = seed_full_pages(b)?
  let qfile = query_file(b, ["#大江戸骨董市", "# comment line"])?
  let ran = go_main(b, ["research", "--queries", qfile.display()])?
  assert ran.code == 0, ran.out + ran.err
  assert ran.out == "3 photo posts, 0 images, 2 vendors, 1 videos/reels skipped.\nGallery: " + store.join_text(b.out.display(), "index.html") + "\nVendors: " + store.join_text(b.out.display(), "vendors.html") + "\nData: " + store.join_text(b.out.display(), "state.json") + "\n", ran.out
  assert "searching: #大江戸骨董市" in ran.err, ran.err
  assert "#大江戸骨董市: page 1 +2 posts, 2 total, 0 images" in ran.err, ran.err
  assert "#大江戸骨董市: page 2 +1 posts, 3 total, 0 images" in ran.err, ran.err
  assert "research 0/0 " in ran.err, ran.err
  let posts = (b.out / "posts.jsonl").read_lines()?
  assert posts.len() == 3
  let loads = store.load_posts(seed_store(b)?)?
  assert loads.len() == 3
  let state = store.load_state(seed_store(b)?)?
  assert state.queries.len() == 1
  assert state.queries[0].query == "#大江戸骨董市"
  assert state.queries[0].state.cursor == null and state.queries[0].state.pages == 2 and state.queries[0].state.done
  assert state.posts == 3 and state.images == 0 and state.skipped_videos == 1 and state.vendors == 2
  assert state.profile_query != null
  let profile = state.profile_query?
  assert profile.doc_id == "222" and profile.friendly == "PolarisProfilePageContentQuery"
  assert profile.variable_order == ["first", "username"]
  let vendors_list = store.load_vendors(seed_store(b)?)?
  assert vendors_list.len() == 2
  assert vendors_list[0].username == "shop_a" and vendors_list[0].details != null
  assert !(b.out / "job.json").exists()?
  assert (b.out / "index.html").exists()? and (b.out / "vendors.html").exists()? and (b.out / "vendors.md").exists()?
  let markdown = (b.out / "vendors.md").read_text()?
  assert "| 1 | @shop_a |" in markdown, markdown
  let reqs = requests(b)?
  assert count_lines(reqs, "navigate /explore/search/keyword/?q=%23%E5%A4%A7%E6%B1%9F%E6%88%B8%E9%AA%A8%E8%91%A3%E5%B8%82") == 1
  assert count_lines(reqs, "query PolarisKeywordSearchExplorePageRelayQuery first") == 1
  assert count_lines(reqs, "query PolarisKeywordSearchExplorePageRelayPaginationQuery cursor-2") == 1
  assert count_lines(reqs, "navigate /shop_a/") == 1
  assert count_lines(reqs, "query PolarisProfilePageContentQuery first") == 2
}

test resume_from_saved_cursor_and_extend { |ctx|
  let b = bench(ctx)?
  let store_ = seed_store(b)?
  store.init_store(store_)?
  let state = store.ResearchState(
    queries: [store.QueryEntry(query: "oedo antique market", state: store.QueryState(cursor: "cursor-2", pages: 1, done: false))],
    profile_query: null,
    posts: 0,
    images: 0,
    skipped_videos: 0,
    vendors: 0,
  )
  store.save_state(store_, state)?
  let page2: List[Any] = [image_item("p2", "u2", "nobody", "Nobody", "Just a photo", "https://127.0.0.1:1/p2.jpg")]
  let _ = set_search_page(b, "cursor-2", page2, false, null)?
  let qfile = query_file(b, ["oedo antique market"])?
  let resumed = go_main(b, ["research", "--queries", qfile.display()])?
  assert resumed.code == 0, resumed.err
  assert resumed.out.starts_with("1 photo posts, 0 images, 0 vendors, 0 videos/reels skipped.\n"), resumed.out
  let reqs = requests(b)?
  assert count_lines(reqs, "query PolarisKeywordSearchExplorePageRelayQuery first") == 0
  assert count_lines(reqs, "query PolarisKeywordSearchExplorePageRelayPaginationQuery cursor-2") == 1
  let after = store.load_state(store_)?
  assert after.queries[0].state.cursor == null and after.queries[0].state.pages == 2 and after.queries[0].state.done
  assert (b.out / "posts.jsonl").read_lines()?.len() == 1

  let b2 = bench(ctx)?
  let store2 = seed_store(b2)?
  store.init_store(store2)?
  let done_state = store.ResearchState(
    queries: [store.QueryEntry(query: "oedo antique market", state: store.QueryState(cursor: "cursor-2", pages: 1, done: true))],
    profile_query: null,
    posts: 0,
    images: 0,
    skipped_videos: 0,
    vendors: 0,
  )
  store.save_state(store2, done_state)?
  let _ = set_search_page(b2, "cursor-2", page2, false, null)?
  let qfile2 = query_file(b2, ["oedo antique market"])?
  let complete = go_main(b2, ["research", "--queries", qfile2.display()])?
  assert complete.code == 0, complete.err
  assert "already complete: oedo antique market" in complete.err, complete.err
  assert count_lines(requests(b2)?, "navigate /explore/search") == 0
  let _ = clear_requests(b2)?
  let extended = go_main(b2, ["research", "--queries", qfile2.display(), "--extend"])?
  assert extended.code == 0, extended.err
  assert extended.out.starts_with("1 photo posts, 0 images, 0 vendors, 0 videos/reels skipped.\n"), extended.out
  let reqs2 = requests(b2)?
  assert count_lines(reqs2, "query PolarisKeywordSearchExplorePageRelayPaginationQuery cursor-2") == 1
  assert count_lines(reqs2, "query PolarisKeywordSearchExplorePageRelayQuery first") == 0
  let after2 = store.load_state(store2)?
  assert after2.queries[0].state.cursor == null and after2.queries[0].state.pages == 2 and after2.queries[0].state.done
}

test rate_limit_retries_then_success_and_parking { |ctx|
  let b = bench(ctx)?
  let page: List[Any] = [image_item("p1", "u1", "nobody", "Nobody", "Just a photo", "https://127.0.0.1:1/p1.jpg")]
  let _ = set_search_page(b, "first", page, false, null)?
  let _ = set_fault(b, "keyword-search", "first", ["429:0"])?
  let qfile = query_file(b, ["oedo antique market"])?
  let ran = go_main(b, ["research", "--queries", qfile.display()])?
  assert ran.code == 0, ran.err
  assert "rate limited; waiting 0s" in ran.err, ran.err
  assert ran.out.starts_with("1 photo posts, 0 images, 0 vendors, 0 videos/reels skipped.\n"), ran.out
  let reqs = requests(b)?
  assert count_lines(reqs, "query PolarisKeywordSearchExplorePageRelayQuery first") == 2
  assert (b.out / "posts.jsonl").read_lines()?.len() == 1

  let fast_bench = bench(ctx)?
  let _ = set_search_page(fast_bench, "first", page, false, null)?
  let _ = set_fault(fast_bench, "keyword-search", "first", ["429"])?
  let qfile2 = query_file(fast_bench, ["oedo antique market"])?
  let fast_ran = go(fast_bench, ["research", "--queries", qfile2.display(), "--pause-ms", "0"])?
  assert fast_ran.code == 0, fast_ran.err
  assert "rate limited; waiting 60s" in fast_ran.err, fast_ran.err
  assert count_lines(requests(fast_bench)?, "query PolarisKeywordSearchExplorePageRelayQuery first") == 2

  let parked_bench = bench(ctx)?
  let _ = set_search_page(parked_bench, "first", page, false, null)?
  let _ = set_fault(parked_bench, "keyword-search", "first", ["429:0", "429:0", "429:0", "429:0"])?
  let qfile3 = query_file(parked_bench, ["oedo antique market"])?
  let parked = go_main(parked_bench, ["research", "--queries", qfile3.display()])?
  assert parked.code == 3, parked.out + parked.err
  assert parked.out == ""
  assert "Instagram job parked: Instagram rate limited keyword.search. Retry after 0s. Use --resume after resolving it." in parked.err, parked.err
  assert count_lines(requests(parked_bench)?, "query PolarisKeywordSearchExplorePageRelayQuery first") == 4
  assert (parked_bench.out / "job.json").exists()?
  let job_text = (parked_bench.out / "job.json").read_text()?
  assert "\"state\": \"parked\"" in job_text and "\"reason\": \"rate_limit\"" in job_text, job_text
  assert "\"operation\": \"keyword.search\"" in job_text and "\"posts\": 0" in job_text, job_text
  let blocked = go_main(parked_bench, ["research", "--queries", qfile3.display()])?
  assert blocked.code == 3, blocked.out + blocked.err
  assert "Research job parked (rate_limit):" in blocked.err and "Resolve it, then re-run with --resume." in blocked.err, blocked.err
  assert count_lines(requests(parked_bench)?, "query PolarisKeywordSearchExplorePageRelayQuery first") == 4
  let _ = remove_fault(parked_bench, "keyword-search", "first")?
  let resumed = go_main(parked_bench, ["research", "--queries", qfile3.display(), "--resume"])?
  assert resumed.code == 0, resumed.err
  assert !(parked_bench.out / "job.json").exists()?
  assert count_lines(requests(parked_bench)?, "query PolarisKeywordSearchExplorePageRelayQuery first") == 5
  assert (parked_bench.out / "posts.jsonl").read_lines()?.len() == 1
}

test recapture_after_page_failure_and_shape_change { |ctx|
  let b = bench(ctx)?
  let page1: List[Any] = [image_item("p1", "u1", "nobody", "Nobody", "Just a photo", "https://127.0.0.1:1/p1.jpg")]
  let page2: List[Any] = [image_item("p2", "u1", "nobody", "Nobody", "Second photo", "https://127.0.0.1:1/p2.jpg")]
  let _ = set_search_page(b, "first", page1, true, "cursor-2")?
  let _ = set_search_page(b, "cursor-2", page2, false, null)?
  let _ = set_fault(b, "keyword-search", "cursor-2", ["404"])?
  let qfile = query_file(b, ["oedo antique market"])?
  let ran = go_main(b, ["research", "--queries", qfile.display()])?
  assert ran.code == 0, ran.err
  assert "re-capturing search session for oedo antique market after: Instagram keyword.search returned HTTP 404." in ran.err, ran.err
  assert ran.out.starts_with("2 photo posts, 0 images, 1 vendors, 0 videos/reels skipped.\n"), ran.out
  let reqs = requests(b)?
  assert count_lines(reqs, "navigate /explore/search/keyword/?q=oedo+antique+market") == 2
  assert count_lines(reqs, "query PolarisKeywordSearchExplorePageRelayQuery first") == 1
  assert count_lines(reqs, "query PolarisKeywordSearchExplorePageRelayPaginationQuery cursor-2") == 2
  assert (b.out / "posts.jsonl").read_lines()?.len() == 2

  let shape_bench = bench(ctx)?
  let broken: Map[Any] = {data: {unexpected: true}, errors: [], errorSummary: null}
  write_json(shape_bench.scenario / "keyword-search" / "first.json", broken)?
  let qfile2 = query_file(shape_bench, ["oedo antique market"])?
  let shaped = go_main(shape_bench, ["research", "--queries", qfile2.display()])?
  assert shaped.code == 3, shaped.out + shaped.err
  assert "Instagram keyword search returned no xdt_fbsearch__top_serp_graphql; the response shape may have changed. Progress is saved." in shaped.err, shaped.err
  assert "Instagram job parked:" in shaped.err, shaped.err
  let job_text = (shape_bench.out / "job.json").read_text()?
  assert "\"reason\": \"shape\"" in job_text and "\"operation\": \"keyword.search\"" in job_text, job_text
}

test vendor_scan_adds_profile_posts { |ctx|
  let b = bench(ctx)?
  let page1: List[Any] = [image_item("p1", "u1", "shop_a", "TANKYODO 骨董", "Oedo Antique Market 大江戸骨董市 Loc. B2-7", "https://127.0.0.1:1/p1.jpg")]
  let _ = set_search_page(b, "first", page1, false, null)?
  let nodes: List[Any] = [
    timeline_node("v1", "shop_a", "Antique items #骨董 @dealer", "https://127.0.0.1:1/v1.jpg"),
    timeline_video("v2", "shop_a", "A vendor reel", "https://127.0.0.1:1/v2.jpg"),
    timeline_node("p1", "shop_a", "duplicate known post", "https://127.0.0.1:1/p1.jpg"),
  ]
  let _ = set_profile_posts(b, "first", nodes, false, null)?
  let qfile = query_file(b, ["oedo antique market"])?
  let ran = go_main(b, ["research", "--queries", qfile.display(), "--vendor-posts", "5", "--vendor-limit", "10"])?
  assert ran.code == 0, ran.out + ran.err
  assert "vendor feed: @shop_a" in ran.err, ran.err
  assert "vendor feeds: 1 new posts from 1 vendors" in ran.err, ran.err
  assert ran.out.starts_with("2 photo posts, 0 images, 1 vendors, 0 videos/reels skipped.\n"), ran.out
  let posts = store.load_posts(seed_store(b)?)?
  assert posts.len() == 2
  let added = posts[1]
  assert added.shortcode == "v1" and added.source_query == "vendor:shop_a"
  assert added.media_id == "pk-v1" and added.like_count == 7.0 and added.taken_at == 1700000001.0
  assert added.author.username == "shop_a" and added.author.full_name == "Japanese Antiques TANKYODO Tansu"
  assert added.hashtags == ["骨董"] and added.mentions == ["dealer"]
  let reqs = requests(b)?
  assert count_lines(reqs, "navigate /shop_a/") == 2
  assert count_lines(reqs, "query PolarisProfilePageContentQuery first") == 1
  assert count_lines(reqs, "query PolarisProfilePostsQuery first") == 1
}

test repair_fills_and_refreshes_media { |ctx|
  let listener = net.listen("127.0.0.1", 0)?
  let base = f"http://127.0.0.1:{listener.port}"
  let b = bench(ctx)?
  let store_ = seed_store(b)?
  store.init_store(store_)?
  let post = store.Post(
    shortcode: "ABC123",
    media_id: "1",
    author: store.Author(id: "1", username: "shop", full_name: "Shop", is_verified: false),
    caption: "Oedo Antique Market",
    hashtags: [],
    mentions: [],
    taken_at: null,
    like_count: 0.0,
    comment_count: 0.0,
    post_type: "carousel",
    images: [
      store.ImageRef(url: base + "/one.jpg", width: 10.0, height: 10.0),
      store.ImageRef(url: base + "/copy.jpg", width: 10.0, height: 10.0),
    ],
    source_query: "oedo antique market",
  )
  let _ = store.append_post(store_, post, null)?
  fsutil.write_atomic_text(store_.media_dir / "ABC123_2.jpg.part", "foreign repair stage")?
  let files: Map[Str] = {"/one.jpg": "photo one", "/copy.jpg": "photo copy"}
  let served = serve(b, listener, files, ["repair"], false)?
  assert served.code == 0, served.out + served.err
  assert served.out == "repair: checked 1, downloaded 2, refreshed 0, failed 0, posts still missing photos 0\n", served.out
  assert served.asked == ["/one.jpg", "/copy.jpg"], json.encode(served.asked)?
  assert (store_.media_dir / "ABC123.jpg").read_text()? == "photo one"
  assert (store_.media_dir / "ABC123_2.jpg").read_text()? == "photo copy"
  assert (store_.media_dir / "ABC123_2.jpg.part").read_text()? == "foreign repair stage"
  let mask = fs.umask()?
  let expected_mode = (0o666).word_and((0o777).word_xor(mask))
  let meta = fs.stat(store_.media_dir / "ABC123.jpg")?
  assert meta.mode.word_and(0o777) == expected_mode, f"{meta.mode}"

  let refresh_bench = bench(ctx)?
  let refresh_store = seed_store(refresh_bench)?
  store.init_store(refresh_store)?
  let expired = store.Post(
    shortcode: "ABC123",
    media_id: "1",
    author: store.Author(id: "1", username: "shop", full_name: "Shop", is_verified: false),
    caption: "Oedo Antique Market",
    hashtags: [],
    mentions: [],
    taken_at: null,
    like_count: 0.0,
    comment_count: 0.0,
    post_type: "carousel",
    images: [
      store.ImageRef(url: base + "/one.jpg", width: 10.0, height: 10.0),
      store.ImageRef(url: base + "/expired.jpg", width: 10.0, height: 10.0),
    ],
    source_query: "oedo antique market",
  )
  let _ = store.append_post(refresh_store, expired, null)?
  fsutil.write_atomic_text(refresh_store.media_dir / "ABC123_2.jpg.part", "foreign repair stage")?
  let _ = set_post_scripts(refresh_bench, "ABC123", ["https://127.0.0.1:1/fresh.jpg", "https://127.0.0.1:1/fresh-two.jpg"])?
  let refresh_files: Map[Str] = {"/one.jpg": "photo one"}
  let refreshed = serve(refresh_bench, listener, refresh_files, ["repair"], false)?
  assert refreshed.code == 0, refreshed.out + refreshed.err
  assert "repair: checked 1, downloaded 1, refreshed 1, failed 1, posts still missing photos 1" in refreshed.out, refreshed.out
  assert "refreshing media for ABC123" in refreshed.err, refreshed.err
  assert "repair failure ABC123:" in refreshed.err, refreshed.err
  let updated = store.load_posts(refresh_store)?
  assert updated.len() == 1 and updated[0].images[0].url == "https://127.0.0.1:1/fresh.jpg"
  assert updated[0].images[1].url == "https://127.0.0.1:1/fresh-two.jpg"
  let refreshed_posts = (refresh_store.posts_path).read_text()?
  assert "fresh.jpg" in refreshed_posts
  assert refreshed_posts.replace("https://127.0.0.1:1/", with: "https://example.com/") == support.recorded(ctx, "repair-posts.jsonl")?
  assert (refresh_store.media_dir / "ABC123.jpg").read_text()? == "photo one"
  assert !(refresh_store.media_dir / "ABC123_2.jpg").exists()?
  assert (refresh_store.media_dir / "ABC123_2.jpg.part").read_text()? == "foreign repair stage"
  let reqs = requests(refresh_bench)?
  assert count_lines(reqs, "navigate /p/ABC123/") == 1
}

test interrupted_repair_keeps_refreshed_posts { |ctx|
  let b = bench(ctx)?
  let store_ = seed_store(b)?
  store.init_store(store_)?
  for code in ["FIRST1", "SECOND2"] {
    let post = store.Post(
      shortcode: code,
      media_id: code,
      author: store.Author(id: "1", username: "shop", full_name: "Shop", is_verified: false),
      caption: "Oedo Antique Market",
      hashtags: [],
      mentions: [],
      taken_at: null,
      like_count: 0.0,
      comment_count: 0.0,
      post_type: "photo",
      images: [store.ImageRef(url: "https://127.0.0.1:1/expired.jpg", width: 10.0, height: 10.0)],
      source_query: "oedo antique market",
    )
    let _ = store.append_post(store_, post, null)?
    let _ = set_post_scripts(b, code, ["https://127.0.0.1:1/fresh.jpg"])?
  }
  let handle = process.spawn_duplex(plan(b, ["repair", "--pause-ms", "300000"], true), 120s)?
  var err = ""
  for _ in range(1800) {
    break when "refreshing media for SECOND2" in err
    if let Ok(chunk) = handle.read_stderr(65536, timeout: 50ms) {
      break when chunk == null
      err += (chunk ?? b"").decode_lossy()
    }
  }
  assert "refreshing media for SECOND2" in err, err
  process.kill_group(handle.pid, signal: "INT")
  let ended = wait handle?
  assert ended.signaled() and ended.signal_number()? == 2
  let saved = store.load_posts(store_)?
  assert saved.len() == 2
  assert saved[0].images[0].url == "https://127.0.0.1:1/fresh.jpg", saved[0].images[0].url
  assert !(b.out / "run.lock").exists()?
}

test torn_line_held_lock_and_stale_lock { |ctx|
  let b = bench(ctx)?
  let store_ = seed_store(b)?
  store.init_store(store_)?
  let recorded_posts = support.recorded(ctx, "search-edges-posts.jsonl")?
  let lines = recorded_posts.split("\n")
  fsutil.write_atomic_text(store_.posts_path, lines[1] + "\n" + lines[1][..40])?
  let page: List[Any] = [image_item("after_torn", "u1", "nobody", "Nobody", "Just a photo", "https://127.0.0.1:1/p1.jpg")]
  let _ = set_search_page(b, "first", page, false, null)?
  let qfile = query_file(b, ["oedo antique market"])?
  let ran = go_main(b, ["research", "--queries", qfile.display()])?
  assert ran.code == 0, ran.out + ran.err
  assert ran.out.starts_with("2 photo posts, 0 images, 0 vendors, 0 videos/reels skipped.\n"), ran.out
  assert [post.shortcode for post in store.load_posts(store_)?][1] == "after_torn"
  assert (store_.posts_path).read_text()?.starts_with(lines[1] + "\n{")

  let lock_out = b.dir / "locked-out"
  lock_out.mkdir()?
  let pid = process.current_pid()?
  fsutil.write_atomic_text(lock_out / "run.lock", f"{pid}")?
  let blocked = support.run_main(ctx, ["build", "--out", lock_out.display()])?
  assert blocked.code == 1, blocked.out + blocked.err
  assert ("oedo research failed: Another oedo research run is active (pid " + f"{pid}" + ").") in blocked.err, blocked.err
  let stats = support.run_main(ctx, ["stats", "--out", lock_out.display()])?
  assert stats.code == 0, stats.err
  fsutil.write_atomic_text(lock_out / "run.lock", "999999")?
  let recovered = support.run_main(ctx, ["build", "--out", lock_out.display()])?
  assert recovered.code == 0, recovered.err
  assert !(lock_out / "run.lock").exists()?
}

proc waiting_on_pagination(b: Bench, qfile: Path) -> Result[ProcessHandle, Error] {
  let page1: List[Any] = [image_item("p1", "u1", "nobody", "Nobody", "Just a photo", "https://127.0.0.1:1/p1.jpg")]
  let page2: List[Any] = [image_item("p2", "u1", "nobody", "Nobody", "Second photo", "https://127.0.0.1:1/p2.jpg")]
  let _ = set_search_page(b, "first", page1, true, "cursor-2")?
  let _ = set_search_page(b, "cursor-2", page2, false, null)?
  let _ = set_fault(b, "keyword-search", "cursor-2", ["hang"])?
  let handle = process.spawn_duplex(plan(b, ["research", "--queries", qfile.display()], false), 120s)?
  for _ in range(1800) {
    let lines = requests(b)?
    return handle when "query PolarisKeywordSearchExplorePageRelayPaginationQuery cursor-2" in lines
    time.sleep(50ms)
  }
  fail "the research never asked for the second cursor"
}

test ctrl_c_saves_progress_and_resume_continues { |ctx|
  let b = bench(ctx)?
  let qfile = query_file(b, ["oedo antique market"])?
  let handle = waiting_on_pagination(b, qfile)?
  time.sleep(150ms)
  process.kill_group(handle.pid, signal: "INT")
  let ended = wait handle?
  assert ended.signaled()
  assert ended.signal_number()? == 2
  assert !(b.out / "job.json").exists()?
  assert !(b.out / "run.lock").exists()?
  let store_ = seed_store(b)?
  assert (b.out / "posts.jsonl").read_lines()?.len() == 1
  let state = store.load_state(store_)?
  assert state.queries[0].state.cursor == "cursor-2" and state.queries[0].state.pages == 1 and !state.queries[0].state.done
  let _ = clear_requests(b)?
  let _ = remove_fault(b, "keyword-search", "cursor-2")?
  let resumed = go_main(b, ["research", "--queries", qfile.display()])?
  assert resumed.code == 0, resumed.err
  assert resumed.out.starts_with("2 photo posts, 0 images, 1 vendors, 0 videos/reels skipped.\n"), resumed.out
  let reqs = requests(b)?
  assert count_lines(reqs, "query PolarisKeywordSearchExplorePageRelayQuery first") == 0
  assert count_lines(reqs, "query PolarisKeywordSearchExplorePageRelayPaginationQuery cursor-2") == 1
  let after = store.load_state(store_)?
  assert after.queries[0].state.done and after.queries[0].state.pages == 2
  assert (b.out / "posts.jsonl").read_lines()?.len() == 2
}

test killed_run_locks_out_another_and_recovers { |ctx|
  let b = bench(ctx)?
  let qfile = query_file(b, ["oedo antique market"])?
  let handle = waiting_on_pagination(b, qfile)?
  let competing = go_main(b, ["research", "--queries", qfile.display()])?
  assert competing.code == 1, competing.out + competing.err
  assert "oedo research failed: Another oedo research run is active (pid " in competing.err, competing.err
  process.kill_group(handle.pid, signal: "KILL")
  let _ = wait handle?
  assert !(b.out / "job.json").exists()?
  let _ = clear_requests(b)?
  let _ = remove_fault(b, "keyword-search", "cursor-2")?
  let resumed = go_main(b, ["research", "--queries", qfile.display()])?
  assert resumed.code == 0, resumed.err
  assert resumed.out.starts_with("2 photo posts, 0 images, 1 vendors, 0 videos/reels skipped.\n"), resumed.out
  assert count_lines(requests(b)?, "query PolarisKeywordSearchExplorePageRelayPaginationQuery cursor-2") == 1
  assert (b.out / "posts.jsonl").read_lines()?.len() == 2
}
