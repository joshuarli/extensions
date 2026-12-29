##! Copy unlocked notes and skip previously imported identifiers.

use app
use note
use picture
use stdlib.html
use tansu

pure squash(value: Str) -> Str { rx"\s+".replace(value, with: " ").trim() }

pure attachment(entry: app.Attachment) -> Str? {
  if let address = entry.url {
    if let Ok(url) = net.parse_url(address) {
      if url.scheme in ["https", "http"] {
        let label = note.escape(squash(entry.name ?? address))
        return f"- [{label}](<{url.href}>)"
      }
    }
  }
  if let name = entry.name {
    return null when rx"(?i)\.(avif|gif|heic|heif|jpe?g|png|tiff?|webp)$".matches(name)
    return f"- {note.escape(squash(name))} (only in Apple Notes)"
  }
  null
}

## Build the vault item without sending the raw HTML or embedded source addresses.
export proc item(ref: app.Ref, attachments: List[app.Attachment], text: Str) -> Result[tansu.Item, Error] {
  var title = squash(ref.name)
  if title == "" { title = "Untitled" }
  if title.count_chars() > 120 { title = title[..119].trim_end() + "…" }
  let created = time.format_ms(ref.createdMs, "%Y-%m-%d")?
  let edited = time.format_ms(ref.modifiedMs, "%Y-%m-%d")?
  let folder = note.escape(squash(ref.folder))
  var blocks = ["# " + note.escape(title), f"Apple Notes · {folder} · created {created} · edited {edited}"]
  if text != "" { blocks += [text] }
  let remaining: List[Str] = collect {
    for entry in attachments { if let line = attachment(entry) { yield line } }
  }
  if !remaining.is_empty() { blocks += ["Attachments:\n\n" + remaining.join("\n")] }
  tansu.Item(source: "apple-notes", externalId: ref.id, title:, url: null, capturedAtMs: if ref.createdMs < 0 { 0 } else { ref.createdMs }, markdown: blocks.join("\n\n") + "\n")
}

type Saved = {saved: Bool, messages: List[Str]}

proc copy_one(client: tansu.Connection, ref: app.Ref) -> Result[Saved, Error] {
  let content = app.read(ref.id) ?? { return Saved(false, [.message]) }
  let tree = html.fragment(content.html)
  var embeds: Map[Str] = {}
  let messages: List[Str] = collect {
    for source in note.image_sources(tree) {
      let converted = picture.to_webp(source)
      if let Err(error) = converted {
        yield error.message
        embeds[source] = "*This picture is only in Apple Notes.*"
        continue
      }
      embeds[source] = tansu.upload(client, converted?)?
    }
  }
  let markdown = note.note_markdown(tree, ref.name, embeds)?
  tansu.save(client, item(ref, content.attachments, markdown)?)
  Saved(saved: true, messages:)
}

proc progress(done: Int, total: Int, started: Int, tty: Bool) {
  let seconds = (time.now() - started) / 1000
  let duration = if seconds < 60 { f"{seconds}s" } else { f"{seconds / 60}m{f"{100 + seconds % 60}"[1..]}s" }
  let percent = f"{(done * 200 + total) / (2 * total)}"
  let line = f"Importing notes {done}/{total} {" ".repeat(3 - percent.count_chars())?}{percent}% {duration}"
  if tty { io.write_stderr("\r" + line + " ".repeat(90 - line.count_chars())?) } else { eprint $line }
}

## Import in batches and report locked notes and per-note failures separately.
export proc run_import(client: tansu.Connection, folder: Str?) -> Result[Int, Error] {
  let started = time.now()
  let tty = unix.isatty(2)
  defer { if tty { eprint "\rdone" + " ".repeat(86)? } else { eprint "done" } }
  picture.check_encoder()
  tansu.check(client)
  let notes = app.list_notes(folder)?
  let locked = [ref.name for ref in notes if ref.locked]
  let open = [ref for ref in notes if !ref.locked]
  var imported = 0
  var before = 0
  var problems = []
  var offset = 0
  var last = 0
  while offset < open.len() {
    let end = if offset + 100 < open.len() { offset + 100 } else { open.len() }
    let batch = open[offset..end]
    let known = tansu.known(client, [ref.id for ref in batch])?
    for ref in batch {
      if time.now() - last >= 500 { progress(offset, open.len(), started, tty); last = time.now() }
      offset += 1
      if ref.id in known { before += 1; continue }
      let outcome = copy_one(client, ref) ?? { |error|
        if error is tansu.Failure.Refused { problems += [f"  {ref.name}: {error.message}"]; continue }
        return Err(error)
      }
      if outcome.saved { imported += 1 }
      for message in outcome.messages { problems += [f"  {ref.name}: {message}"] }
    }
  }
  print f"Imported: {imported}"
  print f"Imported before: {before}"
  if !locked.is_empty() {
    print f"Locked, not imported: {locked.len()}"
    for name in locked { print f"  {name}" }
  }
  if !problems.is_empty() {
    print f"Problems: {problems.len()}"
    for problem in problems { print $problem }
    return 1
  }
  0
}
