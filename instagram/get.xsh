##! Download missing media for recorded posts and resolve post-page media.

use archive_db
use browser
use compact
use control
use failures
use fsutil
use job
use layout
use model
use video

proc file_present(folder: Path, relative: Str) -> Result[Bool, Error] {
  let size = fsutil.size_or_null(layout.join_rel(folder, relative))?
  size != null and (size ?? 0) > 0
}

proc post_complete_fs(post: model.Post, folder: Path) -> Result[Bool, Error] {
  if model.media_list(post).is_empty() { return false }
  for path in model.media_paths(post) {
    if !file_present(folder, path)? { return false }
  }
  true
}

## Download missing media for one collection, parking typed failures in the job marker.
export proc get_target(db: SqliteDb, client: browser.Client, store: compact.MediaStore, target: Map[Any], root: Path, media_dir: Str, limit: Int?, max_media_bytes: Int, pause_ms: Int, run_: control.Run) -> Result[Map[Any], Error] {
  let key = model.as_text(json.get(target, ["key"], null)) ?? ""
  let kind = model.as_text(json.get(target, ["kind"], null)) ?? ""
  var last: Str? = null
  let outcome = try {
    let dir = layout.collection_dir(root, key)
    let _ = archive_db.require_kind(db, key, kind)?
    let posts = archive_db.posts(db, key)?
    let output = layout.prepare_media_dir(dir, media_dir)?
    output.mkdir()?
    var results: List[Map[Any]] = []
    var pending: List[model.Post] = []
    for post in posts {
      let complete = post_complete_fs(post, output)?
      let shortcode = model.as_text(json.get(post, ["shortcode"], null)) ?? ""
      let row: Map[Any] = {shortcode: shortcode, complete: complete}
      results += [row]
      if !complete { pending += [post] }
    }
    archive_db.reconcile_completion(db, key, results)?
    var downloaded = 0
    var skipped = 0
    var failed = 0
    var total = 0
    for post in pending { total += model.media_jobs(post).len() }
    control.progress(run_, "media " + key, 0, total, "")?
    var first = true
    var done_all = false
    for post in pending {
      control.check(run_)?
      if !first { control.pause(run_, pause_ms)? }
      first = false
      let shortcode = model.as_text(json.get(post, ["shortcode"], null)) ?? ""
      var effective = post
      if model.media_list(post).is_empty() {
        let resolved_outcome = try { browser.post_page(client.tab, shortcode, run_)? }
        match resolved_outcome {
          Ok(resolved) => {
            if !resolved.is_empty() {
              var has_video = false
              var media_new: List[Any] = []
              for reference in resolved {
                let kind_ref = model.as_text(json.get(reference, ["kind"], null)) ?? "image"
                if kind_ref == "video" { has_video = true }
                let item: Map[Any] = {
                  url: model.as_text(json.get(reference, ["url"], null)) ?? "",
                  kind: kind_ref,
                  width: json.get(reference, ["width"], 0),
                  height: json.get(reference, ["height"], 0),
                }
                media_new += [item]
              }
              let post_type = if has_video { "video" } else if resolved.len() > 1 { "carousel" } else { "image" }
              effective = {...post, postType: post_type, media: media_new}
              total += model.media_jobs(effective).len()
              let complete_now = post_complete_fs(effective, output)?
              archive_db.save_post(db, key, effective, complete_now)?
            }
          }
          Err(e) => {
            match e {
              failures.Failure.MediaUnavailable {..} => {
                failed += 1
                control.progress(run_, "media " + key, downloaded + skipped + failed, total, shortcode + " media unavailable")?
                continue
              }
              else => { Err(e)? }
            }
          }
        }
      }
      let effective_type = model.as_text(json.get(effective, ["postType"], null)) ?? ""
      if effective_type == "video" and model.media_list(effective).len() == 1 {
        let final_path = output / (shortcode + ".mp4")
        let existing = fsutil.size_or_null(final_path)?
        if existing == null or (existing ?? 0) == 0 {
          let tracks = browser.hq_tracks(client.tab, shortcode, run_)?
          if tracks != null {
            let video_part = output / (shortcode + ".hqvideo.part")
            let audio_part = output / (shortcode + ".hqaudio.part")
            let hq_outcome = try {
              let video_url = model.as_text(json.get(tracks, ["videoUrl"], null)) ?? ""
              let audio_url = model.as_text(json.get(tracks, ["audioUrl"], null)) ?? ""
              let video_bytes = browser.media_bytes(video_url, max_media_bytes, run_)?
              fsutil.write_atomic_bytes(video_part, video_bytes)?
              let audio_bytes = browser.media_bytes(audio_url, max_media_bytes, run_)?
              fsutil.write_atomic_bytes(audio_part, audio_bytes)?
              video.mux_video_audio(video_part, audio_part, final_path)?
            }
            let _ = fsutil.remove_if_exists(video_part)?
            let _ = fsutil.remove_if_exists(audio_part)?
            match hq_outcome {
              Ok(muxed) => {
                if json.get(muxed, ["ok"], false) == true {
                  let video_url = model.as_text(json.get(tracks, ["videoUrl"], null)) ?? ""
                  let hq_media: List[Any] = [{url: video_url, kind: "video", width: 0, height: 0}]
                  effective = {...effective, postType: "video", media: hq_media}
                  let _ = compact.deduplicate(store, db, final_path, run_)?
                  let complete_now = post_complete_fs(effective, output)?
                  archive_db.save_post(db, key, effective, complete_now)?
                  downloaded += 1
                  last = shortcode
                  control.progress(run_, "media " + key, downloaded, total, shortcode + " (HQ)")?
                } else {
                  failed += 1
                  control.progress(run_, "media " + key, downloaded + failed, total, shortcode + " mux failed")?
                }
              }
              Err(e) => {
                match e {
                  failures.Failure.MediaTooLarge {..} => {
                    skipped += 1
                    control.progress(run_, "media " + key, downloaded + skipped + failed, total, shortcode + " too large")?
                  }
                  failures.Failure.Stopped {..} => { Err(e)? }
                  failures.Failure.Auth {..} => { Err(e)? }
                  failures.Failure.RateLimit {..} => { Err(e)? }
                  failures.Failure.Checkpoint {..} => { Err(e)? }
                  failures.Failure.Warning {..} => { Err(e)? }
                  failures.Failure.Unrecognized {..} => { Err(e)? }
                  failures.Failure.Transport {..} => { Err(e)? }
                  failures.Failure.Shape {..} => { Err(e)? }
                  else => { failed += 1 }
                }
              }
            }
            if limit != null and downloaded >= (limit ?? 0) {
              done_all = true
              break
            }
            continue
          }
        }
      }
      for job in model.media_jobs(effective) {
        let relative = model.as_text(json.get(job, ["path"], null)) ?? ""
        let path = layout.join_rel(output, relative)
        let existing = fsutil.size_or_null(path)?
        if existing != null and (existing ?? 0) > 0 {
          skipped += 1
          control.progress(run_, "media " + key, downloaded + skipped, total, "")?
          continue
        }
        let ref = model.object(json.get(job, ["ref"], null))
        let url = model.as_text(json.get(ref, ["url"], null)) ?? ""
        let fetch_outcome = try {
          let bytes = browser.media_bytes(url, max_media_bytes, run_)?
          if bytes.len() == 0 { fail "empty response body" }
          fsutil.write_atomic_bytes(path, bytes)?
          let _ = compact.deduplicate(store, db, path, run_)?
          ()
        }
        match fetch_outcome {
          Ok(_) => {
            downloaded += 1
            last = shortcode
          }
          Err(e) => {
            match e {
              failures.Failure.MediaTooLarge {..} => { skipped += 1 }
              failures.Failure.Stopped {..} => { Err(e)? }
              failures.Failure.Auth {..} => { Err(e)? }
              failures.Failure.RateLimit {..} => { Err(e)? }
              failures.Failure.Checkpoint {..} => { Err(e)? }
              failures.Failure.Warning {..} => { Err(e)? }
              failures.Failure.Unrecognized {..} => { Err(e)? }
              failures.Failure.Transport {..} => { Err(e)? }
              failures.Failure.Shape {..} => { Err(e)? }
              else => { failed += 1 }
            }
          }
        }
        control.progress(run_, "media " + key, downloaded + skipped + failed, total, shortcode)?
        if post_complete_fs(effective, output)? {
          archive_db.save_post(db, key, effective, true)?
        }
        if limit != null and downloaded >= (limit ?? 0) {
          done_all = true
          break
        }
      }
      if done_all { break }
    }
    let stored_files = fsutil.list_files(output)?
    let all_posts = archive_db.posts(db, key)?
    var remaining = 0
    for post in all_posts {
      let shortcode = model.as_text(json.get(post, ["shortcode"], null)) ?? ""
      var paths: List[Str] = []
      if !model.media_list(post).is_empty() {
        paths = model.media_paths(post)
      } else {
        for name in stored_files {
          if name.starts_with(shortcode) { paths += [name] }
        }
      }
      var complete = !paths.is_empty()
      if complete {
        for path in paths {
          if !file_present(output, path)? {
            complete = false
            break
          }
        }
      }
      if !complete { remaining += 1 }
    }
    control.finish(run_, f"media {key}: {downloaded} downloaded, {skipped} skipped, {failed} failed")?
    let summary: Map[Any] = {downloaded: downloaded, skipped: skipped, failed: failed, remaining: remaining}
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
