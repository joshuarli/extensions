import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { fakeTansu } from "../../extension-tansu/test/fake-tansu.ts";
import { importNotes, selectNotes } from "../reference/import.ts";
import { NotesError, type NoteContent, type NoteRef } from "../reference/macos/notes-app.ts";
import { PictureError } from "../reference/macos/webp.ts";

const created = new Date(2019, 2, 2, 23, 30).getTime(),
  edited = new Date(2020, 11, 1, 8).getTime();

function note(id: string, fields: Partial<NoteRef> = {}): NoteRef {
  return { id, name: "Note " + id, folder: "Notes", createdMs: created, modifiedMs: edited, locked: false, ...fields };
}

function run(tansu: ReturnType<typeof fakeTansu>, notes: readonly NoteRef[], contents: Record<string, NoteContent>) {
  return Effect.runPromise(importNotes(notes, {
    app: {
      list: Effect.succeed(notes),
      read: (id) => contents[id] ? Effect.succeed(contents[id]) : Effect.fail(new NotesError({ message: "unreadable" })),
    },
    client: tansu.client,
    toWebp: (address) =>
      address.endsWith("bad")
        ? Effect.fail(new PictureError({ message: "A picture could not be converted." }))
        : Effect.succeed(new Blob(["webp"], { type: "image/webp" })),
    onProgress: () => {},
  }));
}

describe("the Apple Notes import", () => {
  it("saves a note with its folder, dates, pictures and the names of other files", async () => {
    const tansu = fakeTansu("unused"),
      report = await run(tansu, [note("a", { name: "Trip" })], {
        a: {
          html: '<div>Trip</div><div>Day one</div><div><img src="data:image/png;base64,ok"></div><div><img src="data:image/png;base64,bad"></div>',
          attachments: [{ name: "IMG_1.HEIC", url: null }, { name: "plan.pdf", url: null }, { name: "Hotel", url: "https://hotel.example/" }],
        },
      });
    expect(report).toEqual({
      imported: 1,
      importedBefore: 0,
      locked: [],
      problems: [{ note: "Trip", message: "A picture could not be converted." }],
    });
    expect(tansu.items.get("a")).toEqual({
      source: "apple-notes",
      externalId: "a",
      title: "Trip",
      url: null,
      capturedAtMs: created,
      markdown: [
        "# Trip",
        "Apple Notes · Notes · created 2019-03-02 · edited 2020-12-01",
        "Day one\n![[z-images/copied.webp]]\n*This picture is only in Apple Notes.*",
        "Attachments:",
        "- plan.pdf (only in Apple Notes)\n- [Hotel](<https://hotel.example/>)\n",
      ].join("\n\n"),
    });
  });

  it("goes on after a note it cannot read and skips finished notes when it runs again", async () => {
    const tansu = fakeTansu("unused"),
      notes = [note("a"), note("b"), note("c", { name: "Secret", locked: true })],
      content = { html: "<div>x</div>", attachments: [] };
    expect(await run(tansu, notes, { b: content })).toEqual({
      imported: 1,
      importedBefore: 0,
      locked: ["Secret"],
      problems: [{ note: "Note a", message: "unreadable" }],
    });
    expect(await run(tansu, notes, { a: content, b: content })).toMatchObject({ imported: 1, importedBefore: 1, problems: [] });
  });

  it("goes on after a note Tansu finds too large and stops when Tansu fails", async () => {
    const content = { html: "<div>x</div>", attachments: [] },
      answer = (status: number) => fakeTansu("unused", null, { "/items": () => new Response("", { status }) });
    expect(await run(answer(413), [note("a")], { a: content })).toMatchObject({ imported: 0, problems: [{ note: "Note a" }] });
    await expect(run(answer(503), [note("a")], { a: content })).rejects.toThrow("503");
  });

  it("leaves out deleted notes unless their folder is asked for", () => {
    const notes = [note("a"), note("b", { folder: "Recently Deleted" }), note("c", { folder: "Work" })];
    expect(selectNotes(notes, undefined).map(({ id }) => id)).toEqual(["a", "c"]);
    expect(selectNotes(notes, "Work").map(({ id }) => id)).toEqual(["c"]);
  });
});
