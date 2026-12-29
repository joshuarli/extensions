##! Read-only access to the Notes Apple events interface.

## Folder metadata used to filter notes before reading bodies.
export type Ref = {id: Str, name: Str, folder: Str, createdMs: Int, modifiedMs: Int, locked: Bool}
## An optional file name and web address for a Notes attachment.
export type Attachment = {name: Str?, url: Str?}
## HTML and attachments returned for one note.
export type Content = {html: Str, attachments: List[Attachment]}
## A failed Apple event or invalid response.
export error NotesError = Unavailable

const LIST_SCRIPT = r"""function run() {
  const app = Application("Notes"),
    seen = new Set(),
    notes = [];
  for (const folder of app.folders()) {
    const name = folder.name(),
      ids = folder.notes.id(),
      names = folder.notes.name(),
      created = folder.notes.creationDate(),
      modified = folder.notes.modificationDate(),
      locked = folder.notes.passwordProtected();
    ids.forEach((id, index) => {
      if (seen.has(id)) return;
      seen.add(id);
      notes.push({
        id,
        name: names[index] || "",
        folder: name,
        createdMs: created[index].getTime(),
        modifiedMs: modified[index].getTime(),
        locked: locked[index],
      });
    });
  }
  return JSON.stringify(notes);
}"""
const READ_SCRIPT = r"""function run([id]) {
  const note = Application("Notes").notes.byId(id),
    read = (get) => {
      try {
        return get() || null;
      } catch {
        return null;
      }
    };
  return JSON.stringify({
    html: note.body(),
    attachments: note.attachments().map((attachment) => ({
      name: read(() => attachment.name()),
      url: read(() => attachment.url()),
    })),
  });
}"""

## macOS reports the Apple event error number at the end of the message.
export pure explain(detail: Str) -> Str {
  if detail.ends_with("(-1743)") {
    return "macOS does not let this terminal read Notes. Allow it in System Settings, Privacy & Security, Automation."
  }
  let short = if detail.count_chars() > 300 { detail[..300] } else { detail }
  f"Notes did not answer as expected. {short}"
}

proc query(script: Str, words: List[Str]) -> Result[Any, Error] {
  let response = process.capture(process.command_argv("osascript", ["osascript", "-l", "JavaScript", "-e", script, @words]), max_output: 536870912)?
  guard response.status.ok else { return Err(NotesError.Unavailable(explain(response.stderr.decode_lossy().trim()))) }
  json.decode(response.stdout.decode_lossy())
}

## Only an explicitly selected folder includes recently deleted notes.
export proc list_notes(folder: Str?) -> Result[List[Ref], Error] {
  let notes = query(LIST_SCRIPT, [])?.require(List[Ref])?
  [item for item in notes if if folder == null { item.folder != "Recently Deleted" } else { item.folder == folder }]
}

## Read an unlocked note selected for import.
export proc read(id: Str) -> Result[Content, Error] {
  query(READ_SCRIPT, [id])?.require()
}
