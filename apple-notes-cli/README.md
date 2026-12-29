# Import Apple Notes

`dl apple-notes` copies your notes from the Notes app on a Mac into Tansu, once. It only reads Apple Notes.

The [native command](../apple-notes/main.xsh) uses macOS Automation to read Notes and ImageIO to rotate photos before encoding them. The two system interfaces use fixed JavaScript for Automation programs through `osascript`. The importer and Markdown converter run in XSH. The TypeScript files under `reference/` support the fixture tests.

## Import your notes

1. Install `cwebp`, which compresses the pictures: `brew install webp`.
2. Create a token on the Tansu server and save what it prints to a file that only you can read: `tansu client add apple-notes --scopes save,import`.
3. See your folders and how many notes each holds: `pnpm dl apple-notes --list`. macOS asks whether your terminal may control Notes. Allow it.
4. Try one small folder: `pnpm dl apple-notes --server https://notes.example.com --token-file FILE --folder NAME`.
5. Import the rest: run the same command without `--folder`.

If the import stops, run the same command again. It skips the notes that Tansu already has. When you are done, revoke the token with `tansu client revoke`.

The command exits with 0 when every unlocked note was copied, 1 when something could not be copied, and 2 for a wrong option.

## What a note becomes

Each Apple note becomes one new note in `imports/`. The line under its title names the folder and the days it was created and last edited. Text, headings, lists, tables, links, monospaced text and pictures are kept. Pictures are turned upright and stored as WebP.

## What is not copied

- **Locked notes.** The report lists them. Remove the lock in Apple Notes and run the command again.
- **Other files**, such as PDFs and recordings. The note names each one.
- **Ticks in checklists.** Apple Notes gives a checklist to other programs as a plain list.
- **Underlines, colors and font sizes.**
- **Notes in Recently Deleted**, unless you name that folder. On a Mac that is not set to English, the folder has another name and its notes are copied too, so empty it first.
- **Later changes.** A note that was imported is not read again.
