##! Scan profile, tagged or saved collections into the archive.

use archive_db
use browser
use control
use failures
use job
use layout
use model

## Record one post by shortcode into its own post collection, parking the job on failure.
export proc scan_post(db: SqliteDb, client: browser.Client, shortcode: Str, root: Path, run_: control.Run) -> Result[Map[Any], Error] {
  let key = "post-" + shortcode
  let kind = "post"
  var last: Str? = null
  let outcome = try {
    archive_db.ensure_post_kind(db)?
    let _ = archive_db.require_kind(db, key, kind)?
    let known = archive_db.post_shortcodes(db, key)?
    if shortcode in known {
      return {key: key, written: 0, total: known.len()}
    }
    let resolved = browser.post_page(client.tab, shortcode)?
    if resolved.is_empty() { fail f"Instagram did not expose media for {shortcode}." }
    var has_video = false
    var media_new: List[Any] = []
    for reference in resolved {
      let kind_ref = model.as_text(json.get(reference, ["kind"], null)) ?? "image"
      if kind_ref == "video" { has_video = true }
      media_new += [{url: model.as_text(json.get(reference, ["url"], null)) ?? "", kind: kind_ref, width: json.get(reference, ["width"], 0), height: json.get(reference, ["height"], 0)}]
    }
    let post_type = if has_video { "video" } else if resolved.len() > 1 { "carousel" } else { "image" }
    let post: model.Post = {shortcode: shortcode, username: null, postType: post_type, caption: null, media: media_new}
    archive_db.commit_scan(db, key, kind, null, true, [post], control.now()?)?
    control.finish(run_, f"scanned {key}: 1 new")?
    let out: Map[Any] = {key: key, written: 1, total: 1}
    out
  }
  match outcome {
    Ok(summary) => summary
    Err(e) => {
      let _ = job.park_typed(root, e, key, last)?
      Err(e)
    }
  }
}

## Scan one collection target, parking the job on any typed failure but an interrupt.
export proc scan_target(db: SqliteDb, client: browser.Client, target: Map[Any], limit: Int?, pause_ms: Int, root: Path, run_: control.Run) -> Result[Map[Any], Error] {
  let key = model.as_text(json.get(target, ["key"], null)) ?? ""
  let kind = model.as_text(json.get(target, ["kind"], null)) ?? ""
  let username = model.as_text(json.get(target, ["username"], null))
  var known: Map[Bool] = {}
  var last: Str? = null
  var written = 0
  let outcome = try {
    let state = archive_db.require_kind(db, key, kind)?
    for code in archive_db.post_shortcodes(db, key)? { known[code] = true }
    if kind == "saved" {
      control.check(run_)?
      control.progress(run_, "list saved", 0, 0, "")?
      let codes = browser.saved_shortcodes(client.tab, username, run_)?
      var posts: List[model.Post] = []
      for shortcode in codes {
        if shortcode in known { continue }
        let post: model.Post = {shortcode: shortcode, username: null, postType: "image", caption: null, media: []}
        posts += [post]
        known[shortcode] = true
        last = shortcode
        if limit != null and posts.len() >= (limit ?? 0) { break }
      }
      archive_db.commit_scan(db, key, kind, null, true, posts, control.now()?)?
      written += posts.len()
    } else {
      let mode = if kind == "tagged" { "tagged" } else { "profile" }
      let session = browser.open_profile(client.tab, username ?? "", mode, run_)?
      var cursor: Str? = null
      if state != null and json.get(state?, ["complete"], true) == false {
        cursor = model.as_text(json.get(state?, ["cursor"], null))
      }
      var has_next = true
      var first = true
      while has_next {
        control.check(run_)?
        if !first { control.pause(run_, pause_ms)? }
        first = false
        let page = browser.profile_page(client.tab, session, cursor, run_)?
        let parsed = if kind == "tagged" {
          model.parse_tagged_page(page.posts, username)?
        } else {
          model.parse_timeline_page(page.posts, username)?
        }
        var fresh: List[model.Post] = []
        for post in parsed {
          let code = model.as_text(json.get(post, ["shortcode"], null)) ?? ""
          if code in known { continue }
          fresh += [post]
          known[code] = true
        }
        let remaining = if limit == null { fresh.len() } else { (limit ?? 0) - written }
        var accepted: List[model.Post] = []
        if remaining >= fresh.len() { accepted = fresh } else if remaining > 0 { accepted = fresh[..remaining] }
        for post in accepted {
          last = model.as_text(json.get(post, ["shortcode"], null))
        }
        let page_consumed = accepted.len() == fresh.len()
        let exhausted = page_consumed and (!page.has_next or page.cursor == null)
        if page_consumed { cursor = page.cursor }
        archive_db.commit_scan(db, key, kind, cursor, exhausted, accepted, control.now()?)?
        written += accepted.len()
        has_next = !exhausted and (limit == null or written < (limit ?? 0))
        control.progress(run_, "scan " + key, written, known.len(), "")?
      }
    }
    let total = archive_db.post_count(db, key)?
    var complete = false
    let maybe_state = archive_db.collection(db, key)?
    if maybe_state != null {
      complete = json.get(maybe_state, ["complete"], false).require(Bool) ?? false
    }
    control.finish(run_, f"scanned {key}: {written} new, {total} total")?
    let summary: Map[Any] = {key: key, written: written, total: total, complete: complete}
    summary
  }
  match outcome {
    Ok(summary) => summary
    Err(e) => {
      let _ = job.park_typed(root, e, key, last)?
      Err(e)
    }
  }
}
