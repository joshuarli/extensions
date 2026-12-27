##! Oedo keyword research, vendor profiling and vendor feed scanning.

use browser
use control
use failures
use model
use parse
use store
use vendors

## Built-in search queries.
export const DEFAULT_QUERIES = [
  "#大江戸骨董市",
  "#oedoantiquemarket",
  "#oedo_antique_market",
  "#骨董市",
  "#古道具",
  "#古美術",
  "#蚤の市",
  "#アンティーク",
  "#antiquemarket",
  "#japaneseantiques",
  "#tokyoantiques",
  "#骨董",
  "#古物",
  "#tokyofleamarket",
  "#antiquejapan",
  "oedo antique market",
  "大江戸骨董市",
  "oedo antique market tokyo",
  "oedo antique market vendors",
  "oedo antique market stalls",
  "骨董市",
  "japanese antique market",
  "tokyo antique market",
  "oedo antiques",
  "大江戸骨董市 古道具",
  "oedo antique market 2026",
  "oedo antique market 2025",
  "oedo antique market sunday",
  "oedo antique market tokyo international forum",
  "tokyo international forum antique market",
  "oedo antique market dealer",
  "oedo antique market ceramics",
  "oedo antique market textiles",
  "japanese antique dealer",
  "japanese antiques tokyo",
  "antique dealer tokyo",
  "antique market japan",
  "tokyo flea market antiques",
  "大江戸骨董市 東京",
  "大江戸骨董市 有楽町",
  "大江戸骨董市 東京国際フォーラム",
  "大江戸骨董市 蚤の市",
  "大江戸骨董市 アンティーク",
  "大江戸骨董市 古美術",
  "大江戸骨董市 古物",
  "大江戸骨董市 骨董",
  "骨董市 東京",
  "骨董市 有楽町",
  "古道具 市",
  "蚤の市 東京",
  "アンティーク 市 東京",
  "古美術 市",
  "東京国際フォーラム 骨董",
  "有楽町 骨董市",
  "骨董 古道具 東京",
]

## Options controlling one research run.
export type ResearchOptions = {queries: List[Str], limit_posts: Int, limit_vendors: Int, pages_per_query: Int, max_images_per_post: Int, pause_ms: Int, max_bytes: Int, rate_limit_retries: Int, resume: Bool, extend: Bool, vendor_posts: Int, vendor_limit: Int}
## The final research counts.
export type ResearchReport = {posts: Int, images: Int, skipped_videos: Int, vendors: Int, state_path: Str}
## Counts from downloading one post's images.
export type DownloadSummary = {downloaded: Int, skipped: Int, failed: Int}

type PacerStep = {current: Int, successes: Int}
type QueryStep = {ok: Bool, data: Map[Any], failure: Error?, current: Int, successes: Int}
type KeywordSession = {initial: store.CapturedQuery, pagination: store.CapturedQuery?}
type ScanResult = {added: Int, images: Int, scanned: Int, current: Int, successes: Int}
type OpenResult = {session: browser.ProfileSession?, current: Int, successes: Int}
type PageResult = {page: browser.Page, current: Int, successes: Int}

## Print one research progress line and the matching progress bar line.
export proc report(run_: control.Run, message: Str) -> Result[Unit, Error] {
  eprint $message
  io.flush_stderr()
  control.progress(run_, "research", 0, 0, message)?
  Ok(())
}

pure pacer_rate_limit(current: Int, retry_after_ms: Int) -> Int {
  let doubled = current * 2
  let target = if doubled > retry_after_ms { doubled } else { retry_after_ms }
  if target > 300000 { 300000 } else { target }
}

pure pacer_success(current: Int, base: Int, successes: Int) -> PacerStep {
  let next_successes = successes + 1
  if next_successes >= 20 {
    let decayed = (current.float() * 0.8).floor() ?? current
    let next_current = if decayed < base { base } else { decayed }
    PacerStep(current: next_current, successes: 0)
  } else {
    PacerStep(current: current, successes: next_successes)
  }
}

proc is_rate_limit(error: Error) -> Bool {
  match error {
    failures.Failure.RateLimit {..} => true
    else => false
  }
}

proc is_stopped(error: Error) -> Bool {
  match error {
    failures.Failure.Stopped {..} => true
    else => false
  }
}

proc rate_limit_ms(error: Error) -> Int {
  match error {
    failures.Failure.RateLimit {retry_after_ms, ..} => retry_after_ms
    else => 0
  }
}

proc is_request_failure(error: Error) -> Bool {
  match error {
    failures.Failure.Auth {..} => true
    failures.Failure.RateLimit {..} => true
    failures.Failure.Checkpoint {..} => true
    failures.Failure.Warning {..} => true
    failures.Failure.Unrecognized {..} => true
    failures.Failure.Transport {..} => true
    failures.Failure.Shape {..} => true
    failures.Failure.Stopped {..} => true
    failures.Failure.AccountMismatch {..} => true
    else => false
  }
}

proc failure_must_rethrow(error: Error) -> Bool {
  match error {
    failures.Failure.Unrecognized {..} => false
    failures.Failure.Shape {..} => false
    failures.Failure.Auth {..} => true
    failures.Failure.RateLimit {..} => true
    failures.Failure.Checkpoint {..} => true
    failures.Failure.Warning {..} => true
    failures.Failure.Transport {..} => true
    failures.Failure.Stopped {..} => true
    failures.Failure.AccountMismatch {..} => true
    else => false
  }
}

proc numeric_any(value: Any) -> Float? {
  match value.require(Int) {
    Ok(found) => found.float()
    Err(_) => match value.require(Float) {
      Ok(found) => found
      Err(_) => null
    }
  }
}

proc to_captured(form: Map[Str], friendly: Str) -> store.CapturedQuery? {
  let doc_id = form.get("doc_id") ?? ""
  if doc_id == "" { return null }
  let raw = form.get("variables") ?? ""
  let decoded = json.decode(raw)
  if decoded is Err(_) { return null }
  let map_result = (decoded ?? null).require(Map[Any])
  if map_result is Err(_) { return null }
  let map = map_result?
  let order = match json.declared_keys(raw) {
    Ok(found) => found
    Err(_) => map.keys()
  }
  store.CapturedQuery(doc_id: doc_id, friendly: friendly, variables: map, variable_order: order)
}

proc capture_keyword_session(tab: browser.Tab, query: Str, run_: control.Run) -> Result[KeywordSession, Error] {
  let forms = browser.capture_forms(tab, parse.search_url(query), [parse.KEYWORD_INITIAL_QUERY, parse.KEYWORD_PAGINATION_QUERY], [parse.KEYWORD_PAGINATION_QUERY], true, null, run_)?
  let initial = match forms.get(parse.KEYWORD_INITIAL_QUERY) {
    Ok(form) => to_captured(form, parse.KEYWORD_INITIAL_QUERY)
    Err(_) => null
  }
  if initial == null {
    return Err(failures.Failure.Unrecognized(message: "Instagram did not issue the keyword search query.", operation: "keyword.search"))
  }
  let pagination = match forms.get(parse.KEYWORD_PAGINATION_QUERY) {
    Ok(form) => to_captured(form, parse.KEYWORD_PAGINATION_QUERY)
    Err(_) => null
  }
  KeywordSession(initial: initial?, pagination: pagination)
}

proc capture_profile_session(tab: browser.Tab, username: Str, run_: control.Run) -> Result[store.CapturedQuery, Error] {
  let forms = browser.capture_forms(tab, parse.profile_url(username), [parse.PROFILE_PAGE_QUERY], [parse.PROFILE_PAGE_QUERY], false, null, run_)?
  let form = match forms.get(parse.PROFILE_PAGE_QUERY) {
    Ok(found) => found
    Err(_) => {
      return Err(failures.Failure.Unrecognized(message: "Instagram did not issue the profile page query.", operation: "profile.details"))
    }
  }
  let captured = to_captured(form, parse.PROFILE_PAGE_QUERY)
  if captured == null {
    return Err(failures.Failure.Unrecognized(message: "Instagram did not issue the profile page query.", operation: "profile.details"))
  }
  captured?
}

proc page_variables(session: store.CapturedQuery, cursor: Str?, first: Bool) -> Map[Any] {
  var variables: Map[Any] = {...session.variables}
  variables = variables.remove("after")
  variables = variables.remove("before")
  if !first and cursor != null {
    variables["after"] = cursor
    if "first" not in variables { variables["first"] = 24 }
  }
  variables
}

proc query_with_retry(tab: browser.Tab, active: store.CapturedQuery, variables: Map[Any], operation: Str, pacer_current_in: Int, pacer_base: Int, pacer_successes_in: Int, retries: Int, run_: control.Run) -> Result[QueryStep, Error] {
  var current = pacer_current_in
  var successes = pacer_successes_in
  var attempt = 0
  let empty: Map[Any] = {}
  var step: QueryStep? = null
  while step == null {
    match try {
      let outcome = browser.query_outcome(tab, active.doc_id, variables, active.friendly, operation, run_)?
      browser.query_data(outcome, operation)?
    } {
      Ok(data) => {
        let next = pacer_success(current, pacer_base, successes)
        step = QueryStep(ok: true, data: data, failure: null, current: next.current, successes: next.successes)
      }
      Err(e) => {
        if is_rate_limit(e) and attempt < retries {
          current = pacer_rate_limit(current, rate_limit_ms(e))
          successes = 0
          let seconds = (current.float() / 1000.0 + 0.5).floor() ?? 0
          report(run_, "rate limited; waiting " + f"{seconds}" + "s")?
          match try { control.pause(run_, current)? } {
            Ok(_) => { attempt += 1 }
            Err(pause_error) => { return Err(pause_error) }
          }
        } else {
          step = QueryStep(ok: false, data: empty, failure: e, current: current, successes: successes)
        }
      }
    }
  }
  guard let found = step else { return Err(error.failure("Request failed.")) }
  found
}

## Download up to max_images photos for one post, skipping existing files.
export proc download_images(tab: browser.Tab, store_: store.ResearchStore, post: store.Post, max_bytes: Int, max_images: Int, run_: control.Run) -> Result[DownloadSummary, Error] {
  var downloaded = 0
  var skipped = 0
  var failed = 0
  if max_images <= 0 { return DownloadSummary(downloaded: 0, skipped: 0, failed: 0) }
  let expected = if post.images.len() < max_images { post.images.len() } else { max_images }
  for index in range(expected) {
    if control.interrupted(run_)? {
      return Err(failures.Failure.Stopped(message: "Stopped by user.", operation: "media.download"))
    }
    let path = store.image_path(store_, post.shortcode, index)
    if store.is_downloaded(path) {
      skipped += 1
      continue
    }
    match try {
      let bytes = browser.media_bytes(post.images[index].url, max_bytes, run_)?
      if bytes.len() == 0 { fail "empty response body" }
      store.write_atomic_bytes(path, bytes)?
    } {
      Ok(_) => { downloaded += 1 }
      Err(e) => {
        match e {
          failures.Failure.MediaTooLarge {..} => { skipped += 1 }
          failures.Failure.Stopped {..} => { return Err(e) }
          failures.Failure.Auth {..} => { return Err(e) }
          failures.Failure.RateLimit {..} => { return Err(e) }
          failures.Failure.Checkpoint {..} => { return Err(e) }
          failures.Failure.Warning {..} => { return Err(e) }
          failures.Failure.Unrecognized {..} => { return Err(e) }
          failures.Failure.Transport {..} => { return Err(e) }
          failures.Failure.Shape {..} => { return Err(e) }
          failures.Failure.AccountMismatch {..} => { return Err(e) }
          failures.Failure.MediaUnavailable {..} => { return Err(e) }
          else => { failed += 1 }
        }
      }
    }
  }
  DownloadSummary(downloaded: downloaded, skipped: skipped, failed: failed)
}

proc find_query(state: store.ResearchState, query: Str) -> store.QueryState? {
  for entry in state.queries {
    if entry.query == query { return entry.state }
  }
  null
}

proc set_query_state(state: store.ResearchState, query: Str, value: store.QueryState) -> store.ResearchState {
  var entries: List[store.QueryEntry] = []
  var found = false
  for entry in state.queries {
    if entry.query == query {
      entries += [store.QueryEntry(query: query, state: value)]
      found = true
    } else {
      entries += [entry]
    }
  }
  if !found { entries += [store.QueryEntry(query: query, state: value)] }
  store.ResearchState(queries: entries, profile_query: state.profile_query, posts: state.posts, images: state.images, skipped_videos: state.skipped_videos, vendors: state.vendors)
}

proc score_before(left: store.Vendor, right: store.Vendor) -> Bool {
  left.score > right.score
}

proc merge_vendors(left: List[store.Vendor], right: List[store.Vendor]) -> List[store.Vendor] {
  var out: List[store.Vendor] = []
  var i = 0
  var j = 0
  while i < left.len() and j < right.len() {
    if score_before(right[j], left[i]) {
      out += [right[j]]
      j += 1
    } else {
      out += [left[i]]
      i += 1
    }
  }
  while i < left.len() {
    out += [left[i]]
    i += 1
  }
  while j < right.len() {
    out += [right[j]]
    j += 1
  }
  out
}

proc sort_by_score(items: List[store.Vendor]) -> List[store.Vendor] {
  if items.len() <= 1 { return items }
  let middle = items.len() / 2
  merge_vendors(sort_by_score(items[..middle]), sort_by_score(items[middle..]))
}

proc first_vendors(items: List[store.Vendor], limit: Int) -> List[store.Vendor] {
  if limit <= 0 { return [] }
  if items.len() <= limit { return items }
  items[..limit]
}

proc open_profile_retry(tab: browser.Tab, username: Str, options: ResearchOptions, current_in: Int, successes_in: Int, run_: control.Run) -> Result[OpenResult, Error] {
  var current = current_in
  var successes = successes_in
  var attempt = 0
  var running = true
  while running {
    match try { browser.open_profile(tab, username, "profile", run_)? } {
      Ok(found) => {
        let next = pacer_success(current, options.pause_ms, successes)
        return OpenResult(session: found, current: next.current, successes: next.successes)
      }
      Err(e) => {
        if is_rate_limit(e) and attempt < options.rate_limit_retries {
          current = pacer_rate_limit(current, rate_limit_ms(e))
          successes = 0
          let seconds = (current.float() / 1000.0 + 0.5).floor() ?? 0
          report(run_, "rate limited; waiting " + f"{seconds}" + "s")?
          match try { control.pause(run_, current)? } {
            Ok(_) => { attempt += 1 }
            Err(pause_error) => { return Err(pause_error) }
          }
        } else if failure_must_rethrow(e) {
          return Err(e)
        } else {
          report(run_, "could not open @" + username + ": " + e.message)?
          return OpenResult(session: null, current: current, successes: successes)
        }
      }
    }
  }
  OpenResult(session: null, current: current, successes: successes)
}

proc profile_page_retry(tab: browser.Tab, session: browser.ProfileSession, cursor: Str?, options: ResearchOptions, current_in: Int, successes_in: Int, run_: control.Run) -> Result[PageResult, Error] {
  var current = current_in
  var successes = successes_in
  var attempt = 0
  var running = true
  while running {
    match try { browser.profile_page(tab, session, cursor, run_)? } {
      Ok(found) => {
        let next = pacer_success(current, options.pause_ms, successes)
        return PageResult(page: found, current: next.current, successes: next.successes)
      }
      Err(e) => {
        if is_rate_limit(e) and attempt < options.rate_limit_retries {
          current = pacer_rate_limit(current, rate_limit_ms(e))
          successes = 0
          let seconds = (current.float() / 1000.0 + 0.5).floor() ?? 0
          report(run_, "rate limited; waiting " + f"{seconds}" + "s")?
          match try { control.pause(run_, current)? } {
            Ok(_) => { attempt += 1 }
            Err(pause_error) => { return Err(pause_error) }
          }
        } else {
          return Err(e)
        }
      }
    }
  }
  Err(error.failure("Profile page request did not finish."))
}

proc fetch_profile_details(tab: browser.Tab, active: store.CapturedQuery, vendor: store.Vendor, run_: control.Run) -> Result[Map[Any], Error] {
  var variables: Map[Any] = {}
  if vendor.id == "" {
    variables = active.variables
  } else {
    variables = {...active.variables}
    variables["id"] = vendor.id
  }
  let outcome = browser.query_outcome(tab, active.doc_id, variables, active.friendly, "profile.details", run_)?
  browser.query_data(outcome, "profile.details")
}

proc scan_vendor_profiles(tab: browser.Tab, store_: store.ResearchStore, options: ResearchOptions, vendor_list: List[store.Vendor], pacer_current_in: Int, pacer_successes_in: Int, run_: control.Run) -> Result[ScanResult, Error] {
  let loaded = store.load_posts(store_)?
  var known: Map[Bool] = {}
  for post in loaded { known[post.shortcode] = true }
  var current = pacer_current_in
  var successes = pacer_successes_in
  var added = 0
  var images = 0
  let targets = first_vendors(vendor_list, options.vendor_limit)
  for vendor in targets {
    if control.interrupted(run_)? { break }
    report(run_, "vendor feed: @" + vendor.username)?
    let opened = open_profile_retry(tab, vendor.username, options, current, successes, run_)?
    current = opened.current
    successes = opened.successes
    let session_option = opened.session
    if session_option == null { continue }
    let active_session = session_option?
    var cursor: Str? = null
    var fetched = 0
    while fetched < options.vendor_posts {
      if control.interrupted(run_)? { break }
      let page_result = profile_page_retry(tab, active_session, cursor, options, current, successes, run_)?
      current = page_result.current
      successes = page_result.successes
      let current_page = page_result.page
      if current_page.posts.is_empty() { break }
      for raw in current_page.posts {
        if fetched >= options.vendor_posts or control.interrupted(run_)? { break }
        let parsed_result = try { model.parse_timeline_node(raw, vendor.username, true)? }
        if parsed_result is Err(_) {
          let parse_error = match parsed_result { Err(found) => found, Ok(_) => error.failure("Timeline node failed.") }
          return Err(parse_error)
        }
        let parsed = match parsed_result { Ok(found) => found, Err(_) => null }
        if parsed == null { continue }
        let timeline_post = parsed?
        let shortcode = model.as_text(json.get(timeline_post, ["shortcode"], null)) ?? ""
        fetched += 1
        if shortcode in known { continue }
        let caption = model.as_text(json.get(timeline_post, ["caption"], null))
        var refs: List[store.ImageRef] = []
        for media_item in model.media_list(timeline_post) {
          let media = model.object(media_item)
          if (model.as_text(json.get(media, ["kind"], null)) ?? "") != "image" { continue }
          let url = model.as_text(json.get(media, ["url"], null)) ?? ""
          let width = numeric_any(media.get("width") ?? null) ?? 0.0
          let height = numeric_any(media.get("height") ?? null) ?? 0.0
          refs += [store.ImageRef(url: url, width: width, height: height)]
        }
        if refs.is_empty() { continue }
        let node = model.object(raw)
        var media_id: Str? = null
        match (node.get("pk") ?? null).require(Str) {
          Ok(found) => { media_id = found }
          Err(_) => { media_id = null }
        }
        var is_verified = false
        if vendor.details != null {
          let details = vendor.details?
          is_verified = details.is_verified
        }
        let post = store.Post(
          shortcode: shortcode,
          media_id: media_id,
          author: store.Author(id: vendor.id, username: vendor.username, full_name: vendor.full_name, is_verified: is_verified),
          caption: caption,
          hashtags: parse.extract_hashtags(caption),
          mentions: parse.extract_mentions(caption),
          taken_at: numeric_any(node.get("taken_at") ?? null),
          like_count: numeric_any(node.get("like_count") ?? null) ?? 0.0,
          comment_count: numeric_any(node.get("comment_count") ?? null) ?? 0.0,
          post_type: if refs.len() > 1 { "carousel" } else { "photo" },
          images: refs,
          source_query: "vendor:" + vendor.username,
        )
        let result = download_images(tab, store_, post, options.max_bytes, options.max_images_per_post, run_)?
        images += result.downloaded
        let appended = store.append_post(store_, post, known)?
        if appended {
          known[shortcode] = true
          added += 1
        }
        control.pause(run_, current)?
      }
      if !current_page.has_next or current_page.cursor == null { break }
      cursor = current_page.cursor
      control.pause(run_, current)?
    }
  }
  ScanResult(added: added, images: images, scanned: targets.len(), current: current, successes: successes)
}

## Run the full research pass over keyword search, vendors and vendor feeds.
export proc run_research(tab: browser.Tab, store_: store.ResearchStore, options: ResearchOptions, run_: control.Run) -> Result[ResearchReport, Error] {
  var state = store.load_state(store_)?
  if options.extend {
    var entries: List[store.QueryEntry] = []
    for entry in state.queries {
      let prior = entry.state
      if prior.done and prior.cursor != null {
        entries += [store.QueryEntry(query: entry.query, state: store.QueryState(cursor: prior.cursor, pages: prior.pages, done: false))]
      } else {
        entries += [entry]
      }
    }
    state = store.ResearchState(queries: entries, profile_query: state.profile_query, posts: state.posts, images: state.images, skipped_videos: state.skipped_videos, vendors: state.vendors)
    store.save_state(store_, state)?
  }
  let loaded = store.load_posts(store_)?
  var known: Map[Bool] = {}
  for post in loaded { known[post.shortcode] = true }
  var posts_count = loaded.len()
  let pacer_base = options.pause_ms
  var pacer_current = options.pause_ms
  var pacer_successes = 0
  var images = state.images
  var skipped_videos = state.skipped_videos
  var all_posts = loaded

  for query in options.queries {
    if control.interrupted(run_)? { break }
    let prior = find_query(state, query)
    if prior != null {
      let prior_state = prior?
      if prior_state.done {
        report(run_, "already complete: " + query)?
        continue
      }
    }
    report(run_, "searching: " + query)?
    var session = capture_keyword_session(tab, query, run_)?
    var cursor: Str? = null
    var page_number = 0
    if prior != null {
      let prior_state = prior?
      cursor = prior_state.cursor
      page_number = prior_state.pages
    }
    while true {
      if control.interrupted(run_)? { break }
      let first = cursor == null
      let active_raw: store.CapturedQuery? = if first { session.initial } else { session.pagination }
      if active_raw == null {
        report(run_, "no pagination query for " + query + "; stopping this query")?
        state = set_query_state(state, query, store.QueryState(cursor: cursor, pages: page_number, done: true))
        store.save_state(store_, state)?
        break
      }
      let active = active_raw?
      let step = query_with_retry(tab, active, page_variables(active, cursor, first), "keyword.search", pacer_current, pacer_base, pacer_successes, options.rate_limit_retries, run_)?
      pacer_current = step.current
      pacer_successes = step.successes
      var data: Map[Any] = {}
      if step.ok {
        data = step.data
      } else {
        let failure = step.failure ?? error.failure("Request failed.")
        if first or !is_request_failure(failure) or is_stopped(failure) or is_rate_limit(failure) {
          return Err(failure)
        }
        report(run_, "re-capturing search session for " + query + " after: " + failure.message)?
        session = capture_keyword_session(tab, query, run_)?
        let retry_active_raw: store.CapturedQuery? = if first { session.initial } else { session.pagination }
        if retry_active_raw == null { return Err(failure) }
        let retry_active = retry_active_raw?
        let second = query_with_retry(tab, retry_active, page_variables(retry_active, cursor, first), "keyword.search", pacer_current, pacer_base, pacer_successes, options.rate_limit_retries, run_)?
        pacer_current = second.current
        pacer_successes = second.successes
        if !second.ok { return Err(second.failure ?? error.failure("Request failed.")) }
        data = second.data
      }
      let page = parse.parse_search_data(data, query)
      if !page.recognized {
        return Err(failures.Failure.Shape(message: "Instagram keyword search returned no " + parse.SEARCH_CONNECTION_KEY + "; the response shape may have changed. Progress is saved.", operation: "keyword.search"))
      }
      skipped_videos += page.skipped_videos
      var fresh = 0
      for post in page.posts {
        if post.shortcode in known { continue }
        if fresh > 0 { control.pause(run_, pacer_current)? }
        let result = download_images(tab, store_, post, options.max_bytes, options.max_images_per_post, run_)?
        images += result.downloaded
        let appended = store.append_post(store_, post, known)?
        if appended {
          known[post.shortcode] = true
          fresh += 1
          posts_count += 1
        }
        if posts_count >= options.limit_posts { break }
      }
      page_number += 1
      var same_cursor = false
      if cursor != null and page.cursor != null { same_cursor = cursor == page.cursor }
      let exhausted = !page.has_next or page.cursor == null or same_cursor
      let capped = page_number >= options.pages_per_query
      state = set_query_state(state, query, store.QueryState(cursor: page.cursor, pages: page_number, done: exhausted))
      state.posts = posts_count
      state.images = images
      state.skipped_videos = skipped_videos
      store.save_state(store_, state)?
      report(run_, query + ": page " + f"{page_number}" + " +" + f"{fresh}" + " posts, " + f"{posts_count}" + " total, " + f"{images}" + " images")?
      if exhausted or capped or posts_count >= options.limit_posts { break }
      cursor = page.cursor
      control.pause(run_, pacer_current)?
    }
    if posts_count >= options.limit_posts { break }
  }

  all_posts = store.load_posts(store_)?
  if control.interrupted(run_)? {
    let vendor_count = store.load_vendors(store_)?.len()
    return ResearchReport(posts: all_posts.len(), images: images, skipped_videos: skipped_videos, vendors: vendor_count, state_path: store_.state_path.display())
  }

  var ranked = vendors.rank_vendors(all_posts, options.limit_vendors)
  let candidates = vendors.mention_candidates(all_posts, 2)
  let mention_limit = (options.limit_vendors + 1) / 2
  let mention_cap = if mention_limit > 10 { mention_limit } else { 10 }
  var mentioned: List[store.Vendor] = []
  var mentioned_count = 0
  for candidate in candidates {
    var present = false
    for vendor in ranked {
      if vendor.username == candidate.username { present = true }
    }
    if present { continue }
    if mentioned_count >= mention_cap { break }
    mentioned += [vendors.mention_vendor(candidate)]
    mentioned_count += 1
  }
  var combined: List[store.Vendor] = []
  for vendor in ranked { combined += [vendor] }
  for vendor in mentioned { combined += [vendor] }
  var ranked_sorted = first_vendors(sort_by_score(combined), options.limit_vendors)

  if ranked_sorted.len() > 0 and !control.interrupted(run_)? {
    var template: store.CapturedQuery? = state.profile_query
    var enriched: List[store.Vendor] = []
    for vendor in ranked_sorted {
      if control.interrupted(run_)? {
        enriched += [vendor]
        continue
      }
      let lookup = try {
        if template == null {
          let captured = capture_profile_session(tab, vendor.username, run_)?
          template = captured
          state.profile_query = captured
          fetch_profile_details(tab, captured, vendor, run_)?
        } else if vendor.id == "" {
          let captured = capture_profile_session(tab, vendor.username, run_)?
          fetch_profile_details(tab, captured, vendor, run_)?
        } else {
          if template != null {
            let existing = template
            fetch_profile_details(tab, existing, vendor, run_)?
          } else {
            fail "Profile session was missing."
          }
        }
      }
      match lookup {
        Ok(data) => {
          let detail = parse.parse_profile_data(data)
          if detail == null {
            enriched += [vendor]
          } else {
            enriched += [vendors.with_details(vendor, detail?, all_posts)]
          }
        }
        Err(e) => {
          report(run_, "profile lookup failed for @" + vendor.username + ": " + e.message)?
          if failure_must_rethrow(e) { return Err(e) }
          enriched += [vendor]
        }
      }
      control.pause(run_, pacer_current)?
    }
    ranked_sorted = first_vendors(sort_by_score(enriched), options.limit_vendors)
  }

  if options.vendor_posts > 0 and ranked_sorted.len() > 0 {
    if !control.interrupted(run_)? {
      let scan = scan_vendor_profiles(tab, store_, options, ranked_sorted, pacer_current, pacer_successes, run_)?
      images += scan.images
      report(run_, "vendor feeds: " + f"{scan.added}" + " new posts from " + f"{scan.scanned}" + " vendors")?
      all_posts = store.load_posts(store_)?
      pacer_current = scan.current
      pacer_successes = scan.successes
    }
  }

  store.write_vendors(store_, ranked_sorted)?
  state.vendors = ranked_sorted.len()
  state.posts = all_posts.len()
  state.images = images
  store.save_state(store_, state)?
  store.clear_job(store_)?
  ResearchReport(posts: all_posts.len(), images: images, skipped_videos: skipped_videos, vendors: ranked_sorted.len(), state_path: store_.state_path.display())
}
