import { Effect } from "effect";
import type { IngestItem, TansuClient, TansuError } from "../../extension-tansu/src/client.ts";
import { escapeText, isWebAddress, markdownLink, shortTitle } from "../../extension-tansu/src/markdown.ts";
import { imageSources, noteMarkdown, parseNote } from "./html.ts";
import type { NoteContent, NoteRef, NotesApp } from "./macos/notes-app.ts";
import type { PictureError } from "./macos/webp.ts";

const SOURCE = "apple-notes",
  KNOWN_BATCH = 100,
  DELETED_FOLDER = "Recently Deleted",
  IMAGE_NAME = /\.(?:avif|gif|heic|heif|jpe?g|png|tiff?|webp)$/iu;

export interface Problem {
  readonly note: string;
  readonly message: string;
}

export interface ImportReport {
  readonly imported: number;
  readonly importedBefore: number;
  readonly locked: readonly string[];
  readonly problems: readonly Problem[];
}

export interface ImportDependencies {
  readonly app: NotesApp;
  readonly client: TansuClient;
  readonly toWebp: (address: string) => Effect.Effect<Blob, PictureError>;
  readonly onProgress: (done: number, total: number) => void;
}

export function selectNotes(notes: readonly NoteRef[], folder: string | undefined): NoteRef[] {
  return notes.filter((note) => folder === undefined ? note.folder !== DELETED_FOLDER : note.folder === folder);
}

/** Skips the notes that are already in the vault, so an interrupted import continues when it runs again. */
export const importNotes = Effect.fnUntraced(function* (notes: readonly NoteRef[], dependencies: ImportDependencies) {
  const { client, onProgress } = dependencies,
    open = notes.filter(({ locked }) => !locked),
    problems: Problem[] = [];
  let imported = 0,
    importedBefore = 0;
  for (let start = 0; start < open.length; start += KNOWN_BATCH) {
    const batch = open.slice(start, start + KNOWN_BATCH),
      known = yield* client.knownItems(SOURCE, batch.map(({ id }) => id));
    for (const [index, note] of batch.entries()) {
      onProgress(start + index, open.length);
      if (known.has(note.id)) {
        importedBefore++;
        continue;
      }
      const result = yield* importNote(note, dependencies).pipe(
        Effect.catchTag("NotesError", ({ message }) => Effect.succeed({ saved: false, messages: [message] })),
        Effect.catchTag("TansuError", (error) =>
          refusesThisNote(error) ? Effect.succeed({ saved: false, messages: [error.message] }) : Effect.fail(error)),
      );
      if (result.saved) imported++;
      problems.push(...result.messages.map((message) => ({ note: note.name, message })));
    }
  }
  return {
    imported,
    importedBefore,
    locked: notes.filter(({ locked }) => locked).map(({ name }) => name),
    problems,
  } satisfies ImportReport;
});

const importNote = Effect.fnUntraced(function* (note: NoteRef, { app, client, toWebp }: ImportDependencies) {
  const content = yield* app.read(note.id),
    body = parseNote(content.html),
    embeds = new Map<string, string>(),
    messages: string[] = [];
  for (const address of imageSources(body)) {
    embeds.set(
      address,
      yield* toWebp(address).pipe(
        Effect.flatMap((webp) => client.uploadImage(webp)),
        Effect.catchTag("PictureError", ({ message }) => {
          messages.push(message);
          return Effect.succeed("*This picture is only in Apple Notes.*");
        }),
      ),
    );
  }
  const outcome = yield* client.saveItem(noteItem(note, content, noteMarkdown(body, note.name, (address) => embeds.get(address) ?? "")));
  return outcome.kind === "rejected"
    ? { saved: false, messages: [...messages, outcome.message] }
    : { saved: true, messages };
});

function noteItem(note: NoteRef, { attachments }: NoteContent, text: string): IngestItem {
  const title = shortTitle(note.name) || "Untitled",
    facts = ["Apple Notes", escapeText(note.folder), "created " + localDate(note.createdMs), "edited " + localDate(note.modifiedMs)],
    leftBehind = attachments.flatMap(({ name, url }) => {
      if (url !== null && isWebAddress(url)) return ["- " + markdownLink(name ?? url, url)];
      return name === null || IMAGE_NAME.test(name) ? [] : ["- " + escapeText(name) + " (only in Apple Notes)"];
    }),
    blocks = ["# " + escapeText(title), facts.join(" · "), text, ...(leftBehind.length > 0 ? ["Attachments:\n\n" + leftBehind.join("\n")] : [])];
  return {
    source: SOURCE,
    externalId: note.id,
    title,
    url: null,
    capturedAtMs: Math.max(0, note.createdMs),
    markdown: blocks.filter(Boolean).join("\n\n") + "\n",
  };
}

/** A refusal that comes from what the note holds, so the other notes can still be imported. */
function refusesThisNote({ status }: TansuError): boolean {
  return status === 400 || status === 413 || status === 422;
}

function localDate(ms: number): string {
  const date = new Date(ms);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
}
