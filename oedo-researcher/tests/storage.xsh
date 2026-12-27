use fsutil
use options
use store
use support

proc temp_store(ctx: TestContext) -> Result[store.ResearchStore, Error] {
  let dir = test.temp_dir(ctx)?
  let store_ = store.research_store(dir.display(), "photos")?
  store.init_store(store_)?
  store_
}

test state_round_trip_matches_typescript { |ctx|
  let store_ = temp_store(ctx)?
  fsutil.write_atomic_text(store_.state_path, support.recorded(ctx, "state.json")?)?
  let state = store.load_state(store_)?
  assert state.queries.len() == 2
  assert state.queries[0].query == "#大江戸骨董市" and state.queries[1].query == "oedo antique market"
  assert state.queries[0].state.cursor == "cursor-2" and state.queries[0].state.pages == 2 and !state.queries[0].state.done
  assert state.queries[1].state.cursor == null and state.queries[1].state.done
  assert state.profile_query != null
  let profile = state.profile_query?
  assert profile.doc_id == "123456" and profile.friendly == "PolarisProfilePageContentQuery"
  assert profile.variable_order == ["after", "first", "include_reel", "username"]
  assert state.posts == 3 and state.images == 4 and state.skipped_videos == 1 and state.vendors == 2
  store.save_state(store_, state)?
  assert store_.state_path.read_text()? == support.recorded(ctx, "state.json")?
  let empty = store.empty_state()
  store.save_state(store_, empty)?
  assert store_.state_path.read_text()? == support.recorded(ctx, "state-empty.json")?
}

test job_records_match_typescript { |ctx|
  let store_ = temp_store(ctx)?
  let decoded = json.decode(support.recorded(ctx, "job.json")?)?
  let job = store.decode_job(decoded, store_.job_path.display())?
  assert job.state == "parked" and job.reason == "rate_limit" and job.operation == "keyword.search"
  assert job.posts == 7 and !job.legacy
  assert store.encode_job_parked(job) == support.recorded(ctx, "job.json")?
  let legacy_text = "{\"reason\":\"auth\",\"message\":\"fixture\",\"operation\":\"saved\",\"posts\":2,\"parkedAt\":\"2026-01-01T00:00:00.000Z\"}"
  let legacy_decoded = json.decode(legacy_text)?
  let legacy = store.decode_job(legacy_decoded, store_.job_path.display())?
  assert legacy.state == "parked" and legacy.legacy and legacy.posts == 2
  assert store.encode_job_running(legacy) == "{\"reason\":\"auth\",\"message\":\"fixture\",\"operation\":\"saved\",\"posts\":2,\"parkedAt\":\"2026-01-01T00:00:00.000Z\",\"state\":\"running\"}"
  assert store.encode_job_running(job) == "{\"state\":\"running\",\"reason\":\"rate_limit\",\"message\":\"slow down 骨董 🎌\",\"operation\":\"keyword.search\",\"posts\":7,\"parkedAt\":\"2026-12-27T12:34:56.789Z\"}"
}

test vendors_jsonl_matches_typescript { |ctx|
  let store_ = temp_store(ctx)?
  fsutil.write_atomic_text(store_.vendors_path, support.recorded(ctx, "vendors.jsonl")?)?
  let vendors_list = store.load_vendors(store_)?
  assert vendors_list.len() == 4
  assert vendors_list[0].username == "unsafe" and vendors_list[1].details != null
  store.write_vendors(store_, vendors_list)?
  assert store_.vendors_path.read_text()? == support.recorded(ctx, "vendors.jsonl")?
}

test posts_jsonl_torn_line_duplicate_and_append { |ctx|
  let store_ = temp_store(ctx)?
  let source = support.recorded(ctx, "search-edges-posts.jsonl")?
  fsutil.write_atomic_text(store_.posts_path, source)?
  let ts_posts = store.load_posts(store_)?
  var ts_lines: List[Str] = []
  for post in ts_posts { ts_lines += [store.encode_post(post)] }
  assert ts_lines.join("\n") + "\n" == source
  let lines = source.split("\n")
  let first = lines[0]
  let second = first.replace("\"sourceQuery\":\"oedo antique market\"", with: "\"sourceQuery\":\"second\"")
  fsutil.write_atomic_text(store_.posts_path, first + "\n" + second + "\n" + first[..40])?
  let posts = store.load_posts(store_)?
  assert posts.len() == 1
  assert posts[0].source_query == "second"
  assert posts[0].shortcode == "EdgeCar1"
  let known: Map[Bool] = {EdgeCar1: true}
  assert !(store.append_post(store_, posts[0], known)?)
  let append_store = temp_store(ctx)?
  fsutil.write_atomic_text(append_store.posts_path, first + "\n")?
  let before_append = store.load_posts(append_store)?
  assert before_append.len() == 1
  let fresh_known: Map[Bool] = {}
  assert store.append_post(append_store, before_append[0], fresh_known)?
  let after = store.load_posts(append_store)?
  assert after.len() == 1
  let final_text = append_store.posts_path.read_text()?
  assert final_text.split("\n")[1] == store.encode_post(before_append[0])
}

test lock_and_atomic_state_publication { |ctx|
  let store_ = temp_store(ctx)?
  store.acquire_lock(store_)? 
  let blocked = match try { store.acquire_lock(store_)? } {
    Err(e) => e.message
    Ok(_) => ""
  }
  assert "Another oedo research run is active" in blocked, blocked
  store.release_lock(store_)?
  let pid = process.current_pid()?
  fsutil.write_atomic_text(store_.lock_path, f"{pid}")?
  match try { store.acquire_lock(store_)? } {
    Err(e) => assert "Another oedo research run is active" in e.message, e.message
    Ok(_) => fail "expected held lock refusal"
  }
  fsutil.write_atomic_text(store_.lock_path, "999999")?
  store.acquire_lock(store_)? 
  assert store_.lock_path.read_text()? == f"{process.current_pid()?}"
  store.release_lock(store_)?
  assert !store_.lock_path.exists()?
}

test state_publication_preserves_foreign_staging_and_mode { |ctx|
  let store_ = temp_store(ctx)?
  let foreign = store_.state_path.display() + ".tmp"
  fsutil.write_atomic_text(fp"{foreign}", "other writer's staging bytes")?
  let state = store.load_state(store_)?
  store.save_state(store_, state)?
  assert (fp"{foreign}").read_text()? == "other writer's staging bytes"
  let mask = fs.umask()?
  let expected_mode = (0o666).word_and((0o777).word_xor(mask))
  let meta = fs.stat(store_.state_path)?
  assert (meta.mode).word_and(0o777) == expected_mode, f"{meta.mode}"
  let leftovers = fsutil.list_names(store_.root)?
  for name in leftovers {
    assert !name.starts_with("state.json.tmp."), name
  }
  let failed_store = temp_store(ctx)?
  let state_two = store.load_state(failed_store)?
  let blocked = failed_store.state_path
  blocked.mkdir()?
  fsutil.write_atomic_text(blocked / "keep", "keep this directory")?
  match try { store.save_state(failed_store, state_two)? } {
    Err(_) => ()
    Ok(_) => fail "expected state replacement failure"
  }
  assert (blocked / "keep").read_text()? == "keep this directory"
  let names = fsutil.list_names(failed_store.root)?
  for name in names {
    assert !name.starts_with("state.json.tmp"), name
  }
}

test query_file_matches_typescript { |ctx|
  let text = support.recorded(ctx, "queries.txt")?
  let queries = options.parse_query_file(text)
  assert json.encode(queries)? == support.recorded(ctx, "queries.json")?
}
