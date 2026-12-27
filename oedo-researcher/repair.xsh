##! Oedo media repair: fill missing photos and refresh expired URLs.

use browser
use control
use failures
use store

## Repair thresholds.
export type RepairOptions = {max_bytes: Int, max_images_per_post: Int, limit: Int}
## One repair failure line.
export type RepairFailure = {shortcode: Str, message: Str}
## The repair summary.
export type RepairReport = {checked: Int, downloaded: Int, refreshed: Int, failed: Int, failures: List[RepairFailure], remaining: Int}

type FetchResult = {status: Str, message: Str}

proc object_map(value: Any) -> Map[Any] {
  match value.require(Map[Any]) {
    Ok(found) => found
    Err(_) => {
      let empty: Map[Any] = {}
      empty
    }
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

proc missing_indexes(store_: store.ResearchStore, post: store.Post, max_images: Int) -> List[Int] {
  if max_images <= 0 { return [] }
  let expected = if post.images.len() < max_images { post.images.len() } else { max_images }
  var missing: List[Int] = []
  for index in range(expected) {
    if !store.is_downloaded(store.image_path(store_, post.shortcode, index)) {
      missing += [index]
    }
  }
  missing
}

proc stopped_error() -> Error { failures.Failure.Stopped(message: "Stopped by user.", operation: "media.repair") }

proc fetch_to_path(tab: browser.Tab, url: Str, path: Path, max_bytes: Int, run_: control.Run) -> Result[FetchResult, Error] {
  let outcome = match try {
    let data = browser.media_bytes(url, max_bytes, run_)?
    if data.len() == 0 { fail "empty response body" }
    store.write_atomic_bytes(path, data)?
    FetchResult(status: "downloaded", message: "")
  } {
    Ok(found) => found
    Err(e) => {
      match e {
        failures.Failure.MediaTooLarge {..} => FetchResult(status: "skipped", message: "")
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
        else => FetchResult(status: "failed", message: e.message)
      }
    }
  }
  outcome
}

## Repair posts in place, returning the summary.
export proc repair_media(tab: browser.Tab, store_: store.ResearchStore, options: RepairOptions, pause_ms: Int, run_: control.Run) -> Result[RepairReport, Error] {
  let posts = store.load_posts(store_)?
  var updates: Map[store.Post] = {}
  var failures: List[RepairFailure] = []
  var checked = 0
  var downloaded = 0
  var refreshed = 0
  var failed = 0
  for post in posts {
    if control.interrupted(run_)? { return Err(stopped_error()) }
    if options.limit > 0 and checked >= options.limit { break }
    checked += 1
    let missing = missing_indexes(store_, post, options.max_images_per_post)
    if missing.is_empty() { continue }
    var still_missing: List[Int] = []
    for index in missing {
      if downloaded + failed > 0 { control.pause(run_, pause_ms)? }
      if index >= post.images.len() { continue }
      let ref = post.images[index]
      let result = fetch_to_path(tab, ref.url, store.image_path(store_, post.shortcode, index), options.max_bytes, run_)?
      if result.status == "downloaded" {
        downloaded += 1
      } else if result.status == "failed" {
        still_missing += [index]
      }
    }
    if still_missing.is_empty() { continue }
    eprint ("refreshing media for " + post.shortcode)
    io.flush_stderr()
    let media_result = try { browser.post_page(tab, post.shortcode)? }
    if media_result is Err(_) {
      let error = match media_result { Err(found) => found, Ok(_) => error.failure("post page failed") }
      if error is failures.Failure.Stopped {..} { return Err(error) }
      for _ in range(still_missing.len()) {
        failed += 1
        if failures.len() < 100 {
          failures += [RepairFailure(shortcode: post.shortcode, message: error.message)]
        }
      }
      continue
    }
    var media: List[Map[Any]] = []
    match media_result {
      Ok(found) => { media = found }
      Err(_) => ()
    }
    var fresh: List[store.ImageRef] = []
    for entry_any in media {
      let entry = object_map(entry_any)
      let kind = match (entry.get("kind") ?? null).require(Str) { Ok(found) => found, Err(_) => "" }
      if kind != "image" { continue }
      let url = match (entry.get("url") ?? null).require(Str) { Ok(found) => found, Err(_) => "" }
      if url == "" { continue }
      let width = numeric_any(entry.get("width") ?? null) ?? 0.0
      let height = numeric_any(entry.get("height") ?? null) ?? 0.0
      fresh += [store.ImageRef(url: url, width: width, height: height)]
    }
    if fresh.is_empty() {
      for _ in range(still_missing.len()) {
        failed += 1
        if failures.len() < 100 {
          failures += [RepairFailure(shortcode: post.shortcode, message: "post page exposed no still photos")]
        }
      }
      continue
    }
    let post_type = if fresh.len() > 1 { "carousel" } else { "photo" }
    updates[post.shortcode] = store.Post(shortcode: post.shortcode, media_id: post.media_id, author: post.author, caption: post.caption, hashtags: post.hashtags, mentions: post.mentions, taken_at: post.taken_at, like_count: post.like_count, comment_count: post.comment_count, post_type: post_type, images: fresh, source_query: post.source_query)
    refreshed += 1
    let expected = if fresh.len() < options.max_images_per_post { fresh.len() } else { options.max_images_per_post }
    for index in range(expected) {
      if control.interrupted(run_)? { return Err(stopped_error()) }
      let path = store.image_path(store_, post.shortcode, index)
      if store.is_downloaded(path) { continue }
      control.pause(run_, pause_ms)?
      let result = fetch_to_path(tab, fresh[index].url, path, options.max_bytes, run_)?
      if result.status == "downloaded" {
        downloaded += 1
      } else if result.status == "failed" {
        failed += 1
        if failures.len() < 100 {
          failures += [RepairFailure(shortcode: post.shortcode, message: result.message)]
        }
      }
    }
  }
  if !updates.is_empty() {
    var lines: List[Str] = []
    for post in posts {
      let updated = updates.get(post.shortcode) ?? post
      lines += [store.encode_post(updated)]
    }
    store.write_atomic_text(store_.posts_path, lines.join("\n") + "\n")?
  }
  let after = store.load_posts(store_)?
  var remaining = 0
  for post in after {
    if !missing_indexes(store_, post, options.max_images_per_post).is_empty() { remaining += 1 }
  }
  RepairReport(checked: checked, downloaded: downloaded, refreshed: refreshed, failed: failed, failures: failures, remaining: remaining)
}
