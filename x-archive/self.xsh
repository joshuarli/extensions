##! Download self bookmarks and likes through the native browser tab.

use assemble
use browser
use collect
use debug
use interruption
use layout
use media
use media_download
use paths
use progress
use publish_run
use seed
use shadowdriver
use social
use status
use store
use summary

type Options = {kind: Str, batches: List[Any], profileOptions: List[Str], action: Str, render: Bool, maxMediaBytes: Int, out: Str?, backend: Str?, session: Str?, cdpUrl: Str?}
type Ctx = {root: Path, out_root: Path, action: Str, render: Bool, max_bytes: Int, tab: browser.Tab, user_id: Str, handle: Str, log: SqliteDb, reporter: progress.Reporter, ids: debug.QueryIds}
type Finish = {summary: summary.Summary, reporter: progress.Reporter}
type MaybeSummary = {summary: summary.Summary?, reporter: progress.Reporter}

proc now_iso() -> Result[Str, Error] {
  time.format_ms(time.now(), "%Y-%m-%dT%H:%M:%S.000Z", utc: true)
}

proc format_size(bytes: Int) -> Str {
  if bytes == 0 { return "unlimited" }
  if bytes % 1048576 == 0 { return f"{bytes / 1048576} MB" }
  if bytes % 1024 == 0 { return f"{bytes / 1024} KB" }
  f"{bytes} B"
}

proc with_reporter(ctx: Ctx, reporter: progress.Reporter) -> Ctx {
  Ctx(root: ctx.root, out_root: ctx.out_root, action: ctx.action, render: ctx.render, max_bytes: ctx.max_bytes, tab: ctx.tab, user_id: ctx.user_id, handle: ctx.handle, log: ctx.log, reporter:, ids: ctx.ids)
}

proc with_ids(ctx: Ctx, ids: debug.QueryIds) -> Ctx {
  Ctx(root: ctx.root, out_root: ctx.out_root, action: ctx.action, render: ctx.render, max_bytes: ctx.max_bytes, tab: ctx.tab, user_id: ctx.user_id, handle: ctx.handle, log: ctx.log, reporter: ctx.reporter, ids:)
}

proc say(ctx: Ctx, phase: Str, text: Str) -> Result[Ctx, Error] {
  with_reporter(ctx, status.say(ctx.log, ctx.reporter, phase, text)?)
}

proc capture_ids(ctx: Ctx, operations: List[Str]) -> Result[Ctx, Error] {
  var ids = ctx.ids
  for operation in operations {
    if let found = browser.capture_query_id(ctx.tab, operation)? { ids[operation] = found }
  }
  with_ids(ctx, ids)
}

proc is_stopped(ctx: Ctx) -> Result[Bool, Error] {
  match interruption.stopped(ctx.tab.signals)? {
    null => false
    else => true
  }
}

proc write_debug(ctx: Ctx, folder: Path, tool_name: Str, metadata: Any, media: media_download.Summary?, failures: List[Str]) -> Result[Unit, Error] {
  let entries = status.list(ctx.log)?
  let report = debug.build(tool_name, ctx.user_id, folder.display(), "x-archive-cli 0.1.0", metadata, media, failures, entries, ctx.ids)?
  (folder / "debug.json").write(json.encode(report, pretty: true)? + "\n", mode: 0o644)?
  Ok(())
}

proc manifest_entries(root: Path, jobs: List[media.Job], media: media_download.Summary) -> Result[List[Any], Error] {
  let runner = root / "xsh/run"
  let script = root / "x-archive/manifest.xsh"
  var failed: List[Any] = []
  for item in media.failed { failed += [{filename: item.filename, error: item.error}] }
  let input = json.encode({jobs, result: {downloadedDetails: media.downloadedDetails, skipped: media.skipped, failed}})?
  let call = process.command_argv(runner, [runner.display(), script.display()], stdin: bytes.from_text(input))
  let got = process.capture(call)?
  if !got.status.ok { fail got.stderr.decode_lossy() }
  var entries: List[Any] = []
  for line in got.stdout.decode_lossy().lines() {
    if line.trim() != "" { entries += [json.decode(line)?] }
  }
  if entries.len() != jobs.len() { fail "Incomplete media manifest." }
  entries
}

type Rendered = {posts: Int, bytes: Int, output: Str}
type RenderData = {posts: Int, bytes: Int}

proc render_archive(ctx: Ctx, folder: Path) -> Result[Rendered, Error] {
  let runner = ctx.root / "xsh/run"
  let script = ctx.root / "x-archive/render.xsh"
  let output = folder / "archive.html"
  let got = process.capture(process.command_argv(runner, [runner.display(), script.display(), folder.display(), output.display(), "media"]))?
  if !got.status.ok { fail got.stderr.decode_lossy().trim() }
  let parsed = json.decode(got.stdout.decode_lossy())?.require(RenderData)?
  let tenths = (parsed.bytes * 10 + 524288) / 1048576
  io.write_stderr(f"render_archive: wrote {output} ({tenths / 10}.{tenths % 10} MB, {parsed.posts} posts, mode=media)\n")
  Rendered(posts: parsed.posts, bytes: parsed.bytes, output: output.display())
}

proc finish_export(ctx_in: Ctx, kind: Str, tool_name: Str, metadata: Any, folders: List[Any], posts: List[Any], jobs: List[media.Job], missing: Int, reason: Str) -> Result[Finish, Error] {
  var ctx = ctx_in
  let kind_enum = if kind == "bookmarks" { layout.Bookmarks } else { layout.Likes }
  let folder = layout.folder(ctx.out_root, ctx.handle, kind_enum, time.now())?
  let dir = ctx.out_root / folder
  dir.mkdir(parents: true)?
  publish_run.collection(ctx.root, dir, kind, metadata, folders, posts, null)?
  let media = media_download.download(ctx.root, dir, jobs, ctx.max_bytes, ctx.tab.signals)?
  let limit_text = format_size(ctx.max_bytes)
  ctx = say(ctx, "media", "Media: " + f"{jobs.len()} items ({missing} missing or unavailable); fetching {media.planned}" + (if ctx.max_bytes > 0 { f". Skipping files over {limit_text}." } else { ". No size limit." }))?
  for snapshot in media.progress {
    let done = snapshot.downloaded + snapshot.failed + snapshot.skipped
    if done % 25 == 0 or done == snapshot.total {
      var note = f"{snapshot.downloaded} downloaded"
      if snapshot.failed > 0 { note += f" · {snapshot.failed} failed" }
      if snapshot.skipped > 0 { note += f" · {snapshot.skipped} skipped" }
      ctx = with_reporter(ctx, progress.update(ctx.reporter, "media", done, snapshot.total, note))
    }
  }
  if !media.skipped.is_empty() {
    status.add(ctx.log, f"Skipped {media.skipped.len()} media file(s) over {limit_text}; nothing was written to disk for them.")?
  }
  if media.stopped {
    status.add(ctx.log, "Media download stopped; saved media files are kept.")?
  }
  let downloaded_count = jobs.len() - media.total + media.downloaded
  let entries = manifest_entries(ctx.root, jobs, media)?
  publish_run.collection(ctx.root, dir, kind, metadata, folders, posts, entries)?
  var failures: List[Str] = []
  write_debug(ctx, dir, tool_name, metadata, media, failures)?
  var archive_html: Str? = null
  if ctx.render {
    ctx = say(ctx, "rendering", "Rendering archive.html…")?
    match render_archive(ctx, dir) {
      Ok(rendered) => {
        archive_html = rendered.output
        ctx = say(ctx, "rendering", f"Rendered archive.html ({rendered.posts} posts).")?
      }
      Err(e) => {
        failures += ["Rendering failed: " + e.message]
        status.add(ctx.log, "Rendering failed: " + e.message + "; the JSON archive is still complete.")?
        write_debug(ctx, dir, tool_name, metadata, media, failures)?
      }
    }
  }
  Finish(summary: summary.Summary(folder:, jsonFile: f"{kind}.json", posts: posts.len(), mediaTotal: jobs.len(), mediaDownloaded: downloaded_count, mediaFailed: media.failed.len() + missing, mediaSkipped: media.skipped.len(), archiveHtml: archive_html, failures:, collectionReason: reason), reporter: ctx.reporter)
}

proc collect_only_summary(ctx: Ctx, kind: Str) -> Result[MaybeSummary, Error] {
  let dir = paths.store_path(ctx.user_id, kind)?
  let posts = collect.count_posts(ctx.root, dir.parent(), kind)?
  var reason = "unknown"
  if kind == "bookmarks" {
    if let state = collect.bookmarks_state(ctx.root, dir.parent())? { reason = state.reason }
  } else {
    if let state = collect.likes_state(ctx.root, dir.parent())? { reason = state.reason }
  }
  MaybeSummary(summary: summary.Summary(folder: "-", jsonFile: "-", posts:, mediaTotal: 0, mediaDownloaded: 0, mediaFailed: 0, mediaSkipped: 0, archiveHtml: null, failures: [], collectionReason: reason), reporter: ctx.reporter)
}

proc download_bookmarks(ctx_in: Ctx) -> Result[MaybeSummary, Error] {
  var ctx = ctx_in
  let dir = paths.store_path(ctx.user_id, "bookmarks")?.parent()
  if ctx.action != "export" {
    ctx = say(ctx, "collecting", "Scanning bookmarks (existing saved posts are retained)…")?
    match collect.bookmarks(ctx.tab, ctx.root, dir, ctx.user_id, ctx.log, ctx.reporter) {
      Ok(found) => ctx = with_reporter(ctx, found.reporter)
      Err(e) => {
        match e {
          browser.Failure.Stopped {..} => ()
          other => return Err(other)
        }
        ctx = say(ctx, "stopping", "Stopped; exporting what was saved.")?
      }
    }
    if ctx.action == "collect" {
      let only = collect_only_summary(ctx, "bookmarks")?
      return MaybeSummary(summary: only.summary, reporter: ctx.reporter)
    }
  }
  ctx = say(ctx, "export", "Assembling bookmarks.json…")?
  let snapshot = store.read(paths.store_path(ctx.user_id, "bookmarks")?)?
  let archive = assemble.bookmarks(snapshot, ctx.user_id, now_iso()?, defer_unsupported: true)?
  if ctx.action == "export" and archive.bookmarks.is_empty() {
    fail "The local bookmarks archive is empty. Run `x download self` without --export-only."
  }
  var jobs: List[media.Job] = []
  var missing = 0
  for post in archive.bookmarks {
    let planned = media.plan(post)
    jobs += planned.jobs
    missing += planned.missing
  }
  var folders: List[Any] = []
  for folder in archive.folders { folders += [folder] }
  var posts: List[Any] = []
  for post in archive.bookmarks { posts += [post] }
  let finished = finish_export(ctx, "bookmarks", "x-bookmarks-debug", archive.export_metadata, folders, posts, jobs, missing, archive.export_metadata.collection.reason)?
  MaybeSummary(summary: finished.summary, reporter: finished.reporter)
}

proc download_likes(ctx_in: Ctx) -> Result[MaybeSummary, Error] {
  var ctx = ctx_in
  let dir = paths.store_path(ctx.user_id, "likes")?.parent()
  if ctx.action != "export" {
    ctx = say(ctx, "collecting", "Scanning likes (existing saved posts are retained)…")?
    match collect.likes(ctx.tab, ctx.root, dir, ctx.user_id, ctx.log, ctx.reporter) {
      Ok(found) => ctx = with_reporter(ctx, found.reporter)
      Err(e) => {
        match e {
          browser.Failure.Stopped {..} => ()
          other => return Err(other)
        }
        ctx = say(ctx, "stopping", "Stopped; exporting what was saved.")?
      }
    }
    if ctx.action == "collect" {
      let only = collect_only_summary(ctx, "likes")?
      return MaybeSummary(summary: only.summary, reporter: ctx.reporter)
    }
  }
  ctx = say(ctx, "export", "Assembling likes.json…")?
  let snapshot = store.read(paths.store_path(ctx.user_id, "likes")?)?
  let assembled = assemble.likes(snapshot, ctx.user_id, now_iso()?, defer_unsupported: true)?
  if ctx.action == "export" and assembled.archive.likes.is_empty() {
    fail "The local likes archive is empty. Run `x download self` without --export-only."
  }
  var jobs: List[media.Job] = []
  var missing = 0
  for planned in assembled.plans {
    jobs += planned.jobs
    missing += planned.missing
  }
  var posts: List[Any] = []
  for post in assembled.archive.likes { posts += [post] }
  let finished = finish_export(ctx, "likes", "x-likes-debug", assembled.archive.export_metadata, [], posts, jobs, missing, assembled.archive.export_metadata.collection.reason)?
  MaybeSummary(summary: finished.summary, reporter: finished.reporter)
}

proc run_self(options: Options, signals: SqliteDb) -> Result[List[summary.Summary], Error] {
  let folder = process.script_path()?.resolve()?.parent()
  let root = folder.parent()
  let resolved = shadowdriver.resolve("X_ARCHIVE", "xarchive", options.backend, options.session, options.cdpUrl)?
  let hint = if resolved.session != null {
    let session = resolved.session ?? "xarchive"
    f"Not signed in to X in the bctl session \"{session}\". Run `bctl profile login {session}` once, then retry."
  } else {
    "Not signed in to X in this Helium (no twid cookie). Sign in to x.com first."
  }
  let log = status.open()?
  var reporter = progress.create()
  reporter = status.say(log, reporter, "session", f"Connecting to {resolved.endpoint}…")?
  let driver = shadowdriver.executable("X_ARCHIVE")?
  var tab = browser.open(driver, resolved.endpoint, "i/bookmarks", ["Bookmarks", "BookmarkFoldersSlice"], signals, hint)?
  var ctx = Ctx(root:, out_root: paths.downloads_root(options.out)?, action: options.action, render: options.render, max_bytes: options.maxMediaBytes, tab:, user_id: tab.viewer, handle: "", log:, reporter:, ids: {})
  defer browser.close(tab)
  ctx = capture_ids(ctx, ["Bookmarks"])?
  ctx = say(ctx, "session", "Reading captured X credentials…")?
  ctx = say(ctx, "session", "Resolving your X handle for self archives…")?
  let handle = browser.screen_name(tab, tab.viewer)?
  ctx = Ctx(root: ctx.root, out_root: ctx.out_root, action: ctx.action, render: ctx.render, max_bytes: ctx.max_bytes, tab: ctx.tab, user_id: ctx.user_id, handle:, log: ctx.log, reporter: ctx.reporter, ids: ctx.ids)
  tab = ctx.tab
  let moved = layout.migrate(ctx.out_root, handle)?
  if moved > 0 { ctx = say(ctx, "session", f"Moved {moved} existing self archive folder(s) under @{handle}/.")? }
  ctx = say(ctx, "session", "Checking legacy extension archives…")?
  var self_failures: List[Str] = []
  if resolved.session != null {
    ctx = say(ctx, "session", "Seeding needs the Helium extension, which the bctl appliance does not have; continuing with the local store.")?
  } else {
    match seed.seed_from_helium(ctx.root, resolved.endpoint, ctx.user_id) {
      Ok(report) => {
        ctx = say(ctx, "session", f"Seeded from Helium: {report.bookmarks.added} new and {report.bookmarks.updated} updated bookmarks, {report.likes.added} new and {report.likes.updated} updated likes.")?
      }
      Err(e) => {
        self_failures += ["Helium seeding unavailable: " + e.message]
        ctx = say(ctx, "session", "Helium seeding unavailable: " + e.message + ". Continuing with the local store.")?
      }
    }
  }
  var summaries: List[summary.Summary] = []
  var stopped_now = is_stopped(ctx)?
  if !stopped_now {
    browser.visit(tab, "i/bookmarks", ["Bookmarks", "BookmarkFoldersSlice", "BookmarkFolderTimeline"])?
    ctx = capture_ids(ctx, ["Bookmarks", "BookmarkFoldersSlice"])?
  }
  stopped_now = is_stopped(ctx)?
  if !stopped_now and "Bookmarks" in ctx.ids {
    let outcome = download_bookmarks(ctx)?
    ctx = with_reporter(ctx, outcome.reporter)
    if let item = outcome.summary { summaries += [item] }
  } else if !stopped_now {
    ctx = say(ctx, "collecting", "Skipping bookmarks: never captured (open https://x.com/i/history in Helium once).")?
  }
  stopped_now = is_stopped(ctx)?
  if !stopped_now {
    browser.visit(tab, "i/history/likes", ["Likes"])?
    ctx = capture_ids(ctx, ["Likes"])?
  }
  stopped_now = is_stopped(ctx)?
  if !stopped_now and "Likes" in ctx.ids {
    let outcome = download_likes(ctx)?
    ctx = with_reporter(ctx, outcome.reporter)
    if let item = outcome.summary { summaries += [item] }
  } else if !stopped_now {
    ctx = say(ctx, "collecting", "Skipping likes: never captured (open https://x.com/i/history/likes in Helium once).")?
  }
  if !is_stopped(ctx)? {
    match social.download(root, tab, ctx.out_root, handle, ctx.log, ctx.reporter, false) {
      Ok(found) => {
        ctx = with_reporter(ctx, found.reporter)
        ctx = say(ctx, "social", f"Saved {found.summary.following} following and {found.summary.followers} followers to {found.summary.folder}/ ({found.summary.reason}).")?
      }
      Err(e) => {
        if !is_stopped(ctx)? {
          self_failures += ["Following/followers capture failed: " + e.message]
          ctx = say(ctx, "social", "Following/followers capture failed: " + e.message)?
        }
      }
    }
  }
  progress.finish(ctx.reporter, null)
  var result: List[summary.Summary] = []
  for item in summaries {
    var failures = item.failures
    failures += self_failures
    result += [summary.Summary(folder: item.folder, jsonFile: item.jsonFile, posts: item.posts, mediaTotal: item.mediaTotal, mediaDownloaded: item.mediaDownloaded, mediaFailed: item.mediaFailed, mediaSkipped: item.mediaSkipped, archiveHtml: item.archiveHtml, failures:, collectionReason: item.collectionReason)]
  }
  if result.is_empty() and !is_stopped(ctx)? {
    fail "Nothing captured yet. Open https://x.com/i/history and https://x.com/i/history/likes in Helium once, then retry."
  }
  result
}

let signals = interruption.open()?
defer interruption.finish(signals)
on SIGINT [fs, process, error] { interruption.stop(signals, "INT") }
on SIGTERM [fs, process, error] { interruption.stop(signals, "TERM") }

let options = json.decode(args[0])?.require(Options)?
match run_self(options, signals) {
  Ok(summaries) => {
    let file = e"X_ARCHIVE_SUMMARY_FILE" ?? ""
    if file != "" { fp"{file}".write(json.encode(summaries)?) }
    exit 0
  }
  Err(e) => {
    if let _ = interruption.stopped(signals)? {
      eprint "Interrupted. Saved data is kept; re-running resumes."
      interruption.reraise(interruption.stopped(signals)? ?? "INT")
    }
    eprint f"x download failed: {e.message}"
    exit 1
  }
}
