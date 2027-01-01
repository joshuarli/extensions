##! Download ChatGPT conversations and media through one browser tab.

use backend
use browser
use canonical
use client
use fsutil
use history
use jsonutil
use interruption
use listing
use media
use progress
use render
use session
use state

## Parsed download options from the command validator.
export type Options = {kind: Str, since: Str?, until: Str?, sinceMs: Int?, untilMs: Int?, timeField: Str, target: Str?, out: Str?, limit: Int?, maxMediaBytes: Int, includeArchived: Bool, noMedia: Bool, backend: Str?, session: Str?, cdpUrl: Str?}
## The printed outcome of one download run.
export type Outcome = {message: Str, stopped: Bool}

type Counts = {written: Int, refreshed: Int, skipped: Int}
type Listed = {listing: history.Listing, session: session.Session, reporter: progress.Reporter}
type MediaOutcome = {media: history.Media, session: session.Session, stopped: Bool}
type ReportText = {progress: Str, message: Str}

const LIMIT = 100

proc now_iso() -> Result[Str, Error] {
  time.format_ms(time.now(), "%Y-%m-%dT%H:%M:%S.000Z", utc: true)
}

proc stopped_now(signals: SqliteDb) -> Result[Bool, Error] {
  match interruption.stopped(signals)? {
    null => false
    else => true
  }
}

proc known_accounts(root: Path) -> Result[List[Str], Error] {
  if !root.exists()? { return [] }
  var ids: List[Str] = []
  for entry in fs.children(root, ordered: true)? {
    continue when entry.kind != "dir" or !entry.name.starts_with("chatgpt-")
    continue when rx"^chatgpt-[0-9]{4}-[0-9]{2}-[0-9]{2}$".matches(entry.name)
    let path = entry.path / "manifest.json"
    guard let raw = fsutil.read_text_or_null(path)? else { continue }
    let value = jsonutil.decode_json(raw) ?? null
    if value.require(List[Any]) is Ok(_) { continue }
    guard let fields = value.require(Map[Any]) else { fail f"The archive manifest at {path} is unreadable." }
    let id = json.get(fields, ["accountId"], null).require(Str) ?? ""
    if id != "" and id not in ids { ids += [id] }
  }
  ids
}

proc total_of(body: Any) -> Int {
  match json.get(body, ["total"], null).require(Int) {
    Ok(found) => found ?? 0
    Err(_) => 0
  }
}

proc list_scope(tab: browser.Tab, current: session.Session, scope: Str, signals: SqliteDb, reporter_in: progress.Reporter) -> Result[Listed, Error] {
  var active = current
  var reporter = reporter_in
  var chats: List[history.Chat] = []
  var offset = 0
  var pages = 0
  var enumerated = true
  var done = false
  while !done {
    if stopped_now(signals)? {
      enumerated = false
      break
    }
    var path = f"/backend-api/conversations?offset={offset}&limit={LIMIT}&order=updated"
    if scope == "archived" { path += "&is_archived=true" }
    let reply = client.get(tab, active, path)?
    active = reply.session
    let body = json.decode(reply.response.body)?
    let page = listing.decode(body, offset)?
    pages += 1
    for item in page.items { chats += [item.chat] }
    var note: Str? = null
    if !page.items.is_empty() { note = page.items[page.items.len() - 1].chat.title }
    reporter = progress.update(reporter, "list " + scope, chats.len(), total_of(body), note)
    if stopped_now(signals)? {
      enumerated = false
      done = true
    } else if page.nextOffset == null {
      done = true
    } else {
      offset = page.nextOffset?
    }
  }
  Listed(listing: history.Listing(chats:, pages:, enumerated:), session: active, reporter:)
}

proc timeframe(details: history.Details) -> Str {
  let field = if details.timeField == history.Created { "created" } else { "updated" }
  if details.since == null and details.until == null { return f"{field}: any time" }
  let start = details.since ?? "beginning"
  let end = details.until ?? "now"
  f"{field}: {start} .. {end}"
}

proc media_note(media: history.Media) -> Str {
  var text = f"Media: {media.downloaded} downloaded, {media.failed} failed, {media.skipped} skipped."
  if !media.errors.is_empty() {
    let shown = if media.errors.len() > 2 { media.errors[..2] } else { media.errors }
    let examples = [f"{item.id} ({item.error})" for item in shown]
    text += " Failed media: " + examples.join("; ")
    if media.errors.len() > 2 { text += f" and {media.errors.len() - 2} more" }
    text += ". See manifest.json for all failures."
  }
  if !media.oversized.is_empty() { text += " Oversized media: " + media.oversized.join(", ") + "." }
  text
}

proc report_text(counts: Counts, media: history.Media, details: history.Details, saved: history.Summary, stopped: Bool, output: Str) -> Result[Str, Error] {
  let window = timeframe(details)
  var progress_text = f"archived {counts.written}, refreshed {counts.refreshed}, skipped {counts.skipped}, media {media.downloaded}/{media.failed}/{media.skipped}, output {output}"
  var message = f"Archived {counts.written} conversation(s), refreshed {counts.refreshed}, skipped {counts.skipped} already saved. "
  message += media_note(media) + f" Timeframe: {window}. Output: {output}"
  if stopped {
    progress_text += ", stopped"
    message += " Stopped early; rerun to resume."
  }
  json.encode({progress: progress_text, message})
}

proc download_media(tab: browser.Tab, current: session.Session, dir: Path, jobs: List[media.Job], limit: Int, signals: SqliteDb, reporter_in: progress.Reporter) -> Result[MediaOutcome, Error] {
  var active = current
  var reporter = progress.update(reporter_in, "media", 0, jobs.len(), null)
  var downloaded = 0
  var skipped = 0
  var errors: List[history.Failure] = []
  var oversized: List[Str] = []
  var stopped = false
  let media_dir = dir / "media"
  media_dir.mkdir(parents: true)?
  for job in jobs {
    if stopped_now(signals)? {
      stopped = true
      break
    }
    let target = media_dir / job.filename
    if !media.valid_name(job.filename) {
      errors += [history.Failure(id: job.id, error: "Invalid attachment name")]
    } else if target.exists()? {
      skipped += 1
    } else {
      match client.get_bytes(tab, active, job.path) {
        Ok(reply) => {
          active = reply.session
          match media.publish(media_dir, job.filename, reply.bytes, limit, length: reply.bytes.len()) {
            Ok(media.Saved) => downloaded += 1
            Ok(media.Existing) => skipped += 1
            Ok(media.Oversized) => {
              skipped += 1
              oversized += [job.id]
            }
            Err(e) => {
              if target.exists()? {
                skipped += 1
              } else {
                errors += [history.Failure(id: job.id, error: e.message)]
              }
            }
          }
        }
        Err(e) => {
          if target.exists()? {
            skipped += 1
          } else {
            errors += [history.Failure(id: job.id, error: e.message)]
          }
        }
      }
    }
    let done = downloaded + skipped + errors.len()
    reporter = progress.update(reporter, "media", done, jobs.len(), null)
  }
  let sorted_errors = errors |> sort-by canonical.utf16_order(.id)
  let sorted_oversized = oversized |> sort-by canonical.utf16_order(.)
  MediaOutcome(media: history.Media(downloaded:, failed: errors.len(), skipped:, errors: sorted_errors, oversized: sorted_oversized), session: active, stopped:)
}

## Fetch one conversation by id and archive only that chat.
export proc execute_single(tab: browser.Tab, options: Options, signals: SqliteDb) -> Result[Outcome, Error] {
  if stopped_now(signals)? { fail "Stopped by user." }
  guard let target = options.target else { fail "No conversation id given." }
  let out_root = backend.downloads_root(options.out)?
  let known = known_accounts(out_root)?
  let expected: Str? = if known.len() == 1 { known[0] } else { null }
  let current = match client.connect(tab, expected) {
    Ok(found) => found
    Err(e) => { fail f"Not signed in to ChatGPT in the attached browser. Sign in at https://chatgpt.com/ in that browser, then rerun. ({e.message})" }
  }
  var active_session = current
  var reporter = progress.create()
  reporter = progress.update(reporter, "session", 1, 1, "account " + current.account_id)
  let prepared = history.prepare(out_root, expected ?? current.account_id, current.account_id)?
  let dir = prepared.dir
  var manifest = prepared.manifest
  var stopped = false
  var written = 0
  var refreshed = 0
  var skipped = 0
  reporter = progress.update(reporter, "records", 0, 1, target)
  let saved_entry = history.find_entry(manifest, target)
  match fetch_body(tab, active_session, target) {
    Ok(fetched) => {
      active_session = fetched.session
      guard let meta = record_meta(fetched.decoded, target) else { fail f"Conversation {target} did not return a record object." }
      let prior = if saved_entry == null { null } else { history.Version(title: saved_entry?.title ?? "", updated_ms: saved_entry?.updatedMs.float() ?? 0.0, digest: saved_entry?.sha256 ?? "") }
      if history.needs_fetch(prior, meta.title, meta.updatedMs.float()) {
        let entry = save_body(dir, meta, fetched.decoded, manifest)?
        manifest = history.upsert(manifest, entry)
        if saved_entry == null { written += 1 } else { refreshed += 1 }
      } else {
        skipped += 1
      }
    }
    Err(e) => {
      if stopped_now(signals)? {
        stopped = true
      } else {
        return Err(e)
      }
    }
  }
  reporter = progress.update(reporter, "records", written + refreshed, 1, null)
  var media_value = history.Media(downloaded: 0, failed: 0, skipped: 0, errors: [], oversized: [])
  if options.noMedia or stopped {
    reporter = progress.update(reporter, "media", 0, 0, if options.noMedia { "disabled" } else { "stopped" })
  } else {
    let entry = history.find_entry(manifest, target)
    let jobs = if entry == null { [] } else { media.jobs_for_entry({media: [{id: ref.id, filename: ref.filename} for ref in entry?.media]}, {})? }
    let outcome = download_media(tab, active_session, dir, jobs, options.maxMediaBytes, signals, reporter)?
    media_value = outcome.media
    active_session = outcome.session
    if outcome.stopped { stopped = true }
  }
  if stopped_now(signals)? { stopped = true }
  let counts = Counts(written:, refreshed:, skipped:)
  let field = if options.timeField == "created" { history.Created } else { history.Updated }
  let details = history.Details(createdAt: now_iso()?, since: null, until: null, timeField: field, media: media_value)
  let empty = history.Listing(chats: [], pages: 0, enumerated: false)
  let saved = history.summarize(prepared.checkpoint, empty, empty, stopped, manifest)?
  let report = json.decode(report_text(counts, media_value, details, saved, stopped, dir.display())?)?.require(ReportText)?
  reporter = progress.update(reporter, "manifest", 1, 1, null)
  history.publish_manifest(dir, saved, details)?
  state.write(dir / "state.json", saved.next)?
  progress.finish(reporter, report.progress)
  Outcome(message: report.message, stopped:)
}

proc record_meta(body: Any, target: Str) -> history.Chat? {
  guard let fields = body.require(Map[Any]) else { return null }
  let title = json.get(fields, ["title"], null).require(Str) ?? ""
  let id = json.get(fields, ["conversation_id"], null).require(Str) ?? json.get(fields, ["id"], null).require(Str) ?? ""
  if id != "" and id != target { return null }
  let created = listing.millis(json.get(fields, ["create_time"], null))
  let updated = listing.millis(json.get(fields, ["update_time"], null))
  if created is Err(_) or updated is Err(_) { return null }
  history.Chat(id: target, title:, createdMs: created?, updatedMs: updated?)
}

type FetchOutcome = {session: session.Session, entry: history.Entry, written: Bool}
type FetchedBody = {session: session.Session, decoded: Any}

pure entry_to_map(entry: history.Entry) -> Map[Any] {
  {media: [{id: ref.id, filename: ref.filename} for ref in entry.media]}
}

proc fetch_body(tab: browser.Tab, current: session.Session, id: Str) -> Result[FetchedBody, Error] {
  let path = "/backend-api/conversation/" + fsutil.encode_uri_component(id)
  let reply = client.get(tab, current, path)?
  let body = reply.response.body
  if "\n" in body or "\r" in body { fail "Expected a single conversation body." }
  let decoded = json.decode(body)?
  if decoded.require(Map[Any]) is Err(_) { fail f"Conversation {id} did not return a record object." }
  FetchedBody(session: reply.session, decoded:)
}

proc save_body(dir: Path, chat: history.Chat, decoded: Any, manifest: history.Manifest) -> Result[history.Entry, Error] {
  let pointers = media.collect(decoded)?
  let markdown = render.render(decoded, chat.title, pointers)?
  history.write_chat(dir, chat, markdown, pointers)?
}

proc fetch_and_save(tab: browser.Tab, current: session.Session, dir: Path, chat: history.Chat, manifest: history.Manifest) -> Result[FetchOutcome, Error] {
  let fetched = fetch_body(tab, current, chat.id)?
  FetchOutcome(session: fetched.session, entry: save_body(dir, chat, fetched.decoded, manifest)?, written: history.find_entry(manifest, chat.id) == null)
}

## Run one download and return its printed message and stopped flag.
export proc execute(tab: browser.Tab, options: Options, signals: SqliteDb) -> Result[Outcome, Error] {
  if stopped_now(signals)? { fail "Stopped by user." }
  let out_root = backend.downloads_root(options.out)?
  let known = known_accounts(out_root)?
  let expected: Str? = if known.len() == 1 { known[0] } else { null }
  let current = match client.connect(tab, expected) {
    Ok(found) => found
    Err(e) => { fail f"Not signed in to ChatGPT in the attached browser. Sign in at https://chatgpt.com/ in that browser, then rerun. ({e.message})" }
  }
  var active_session = current
  var reporter = progress.create()
  reporter = progress.update(reporter, "session", 1, 1, "account " + current.account_id)
  let prepared = history.prepare(out_root, expected ?? current.account_id, current.account_id)?
  let dir = prepared.dir
  var manifest = prepared.manifest
  var stopped = false
  var active_listing = history.Listing(chats: [], pages: 0, enumerated: false)
  var archived_listing = history.Listing(chats: [], pages: 0, enumerated: false)
  match list_scope(tab, active_session, "active", signals, reporter) {
    Ok(found) => {
      active_listing = found.listing
      active_session = found.session
      reporter = found.reporter
    }
    Err(e) => {
      if stopped_now(signals)? {
        stopped = true
      } else {
        return Err(e)
      }
    }
  }
  if options.includeArchived {
    match list_scope(tab, active_session, "archived", signals, reporter) {
      Ok(found) => {
        archived_listing = found.listing
        active_session = found.session
        reporter = found.reporter
      }
      Err(e) => {
        if stopped_now(signals)? {
          stopped = true
        } else {
          return Err(e)
        }
      }
    }
  } else {
    reporter = progress.update(reporter, "list archived", 0, 0, "disabled")
  }
  var chats: List[history.Chat] = []
  chats += active_listing.chats
  chats += archived_listing.chats
  let field = if options.timeField == "created" { history.Created } else { history.Updated }
  let window = history.Window(field:, since: options.sinceMs, until: options.untilMs)
  let selection = history.select_chats(history.index_of(manifest), chats, window, options.limit)?
  var written = 0
  var refreshed = 0
  reporter = progress.update(reporter, "records", 0, selection.todo.len(), null)
  var sent = 0
  for pick in selection.todo {
    if stopped_now(signals)? {
      stopped = true
      break
    }
    let chat = chats[pick.index]
    reporter = progress.update(reporter, "records", sent, selection.todo.len(), chat.title)
    match fetch_and_save(tab, active_session, dir, chat, manifest) {
      Ok(found) => {
        active_session = found.session
        manifest = history.upsert(manifest, found.entry)
        sent += 1
        if found.written { written += 1 } else { refreshed += 1 }
      }
      Err(e) => {
        if stopped_now(signals)? {
          stopped = true
          break
        }
        return Err(e)
      }
    }
  }
  reporter = progress.update(reporter, "records", written, selection.todo.len(), null)
  var media_value = history.Media(downloaded: 0, failed: 0, skipped: 0, errors: [], oversized: [])
  if options.noMedia {
    reporter = progress.update(reporter, "media", 0, 0, "disabled")
  } else if stopped {
    reporter = progress.update(reporter, "media", 0, 0, "stopped")
  } else {
    let jobs = media.jobs([entry_to_map(entry) for entry in manifest.entries])?
    let outcome = download_media(tab, active_session, dir, jobs, options.maxMediaBytes, signals, reporter)?
    media_value = outcome.media
    active_session = outcome.session
    if outcome.stopped { stopped = true }
  }
  if stopped_now(signals)? { stopped = true }
  let counts = Counts(written:, refreshed:, skipped: selection.skipped)
  let details = history.Details(createdAt: now_iso()?, since: options.since, until: options.until, timeField: field, media: media_value)
  let saved = history.summarize(prepared.checkpoint, active_listing, archived_listing, stopped, manifest)?
  let report = json.decode(report_text(counts, media_value, details, saved, stopped, dir.display())?)?.require(ReportText)?
  reporter = progress.update(reporter, "manifest", 1, 1, null)
  history.publish_manifest(dir, saved, details)?
  state.write(dir / "state.json", saved.next)?
  progress.finish(reporter, report.progress)
  Outcome(message: report.message, stopped:)
}
