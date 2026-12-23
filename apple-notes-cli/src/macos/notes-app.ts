import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Effect, Schema } from "effect";

const MAX_OUTPUT_BYTES = 512 * 1024 * 1024,
  NoteRefSchema = Schema.Struct({
    id: Schema.String,
    name: Schema.String,
    folder: Schema.String,
    createdMs: Schema.Number,
    modifiedMs: Schema.Number,
    locked: Schema.Boolean,
  }),
  NoteContentSchema = Schema.Struct({
    html: Schema.String,
    attachments: Schema.Array(Schema.Struct({ name: Schema.NullOr(Schema.String), url: Schema.NullOr(Schema.String) })),
  }),
  LIST_SCRIPT = `function run() {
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
}`,
  READ_SCRIPT = `function run([id]) {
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
}`;

export type NoteRef = Schema.Schema.Type<typeof NoteRefSchema>;
export type NoteContent = Schema.Schema.Type<typeof NoteContentSchema>;

export class NotesError extends Schema.TaggedError<NotesError>()("NotesError", { message: Schema.String }) {}

export interface NotesApp {
  readonly list: Effect.Effect<readonly NoteRef[], NotesError>;
  readonly read: (id: string) => Effect.Effect<NoteContent, NotesError>;
}

export const notesApp: NotesApp = {
  list: runScript(Schema.Array(NoteRefSchema), LIST_SCRIPT),
  read: (id) => runScript(NoteContentSchema, READ_SCRIPT, id),
};

function runScript<T>(schema: Schema.Decoder<T>, script: string, ...args: string[]): Effect.Effect<T, NotesError> {
  return Effect.tryPromise({
    try: async (signal) => {
      const { stdout } = await promisify(execFile)("osascript", ["-l", "JavaScript", "-e", script, ...args], {
        maxBuffer: MAX_OUTPUT_BYTES,
        signal,
      });
      return Schema.decodeUnknownSync(Schema.fromJsonString(schema))(stdout);
    },
    catch: (cause) => new NotesError({ message: explain(cause) }),
  });
}

function explain(cause: unknown): string {
  return explainOutput(cause instanceof Error && "stderr" in cause ? String(cause.stderr).trim() : String(cause));
}

/** osascript reports the Apple event error number only at the end of its message. */
export function explainOutput(detail: string): string {
  return /\(-1743\)$/u.test(detail)
    ? "macOS does not let this terminal read Notes. Allow it in System Settings, Privacy & Security, Automation."
    : `Notes did not answer as expected. ${detail.slice(0, 300)}`;
}
