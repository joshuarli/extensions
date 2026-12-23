import { readFile } from "node:fs/promises";
import { Effect } from "effect";
import { createTansuClient } from "../../extension-tansu/src/client.ts";
import { parseConnection, type TansuConnection } from "../../extension-tansu/src/settings.ts";
import { createInterruptController, dieBySignal } from "../../lib/cli.ts";
import { createProgressReporter } from "../../lib/progress.ts";
import { help, parseArgs, UsageError, type Command, type ImportOptions } from "./args.ts";
import { importNotes, selectNotes, type ImportReport } from "./import.ts";
import { notesApp, type NoteRef } from "./macos/notes-app.ts";
import { checkCwebp, dataUrlToWebp } from "./macos/webp.ts";

export async function main(argv: readonly string[]): Promise<number> {
  let command: Command;
  try {
    command = parseArgs(argv);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    return usageFailure(error);
  }
  if (command.kind === "help") {
    process.stdout.write(help);
    return 0;
  }
  if (process.platform !== "darwin") {
    process.stderr.write("dl apple-notes: Apple Notes can only be read on a Mac.\n");
    return 1;
  }
  const interrupt = createInterruptController("Stopping. Run the same command again to continue.");
  try {
    if (command.kind === "import") return await runImport(command.options, command.folder, interrupt.signal);
    process.stdout.write(folderCounts(selectNotes(await Effect.runPromise(notesApp.list, { signal: interrupt.signal }), command.folder)));
    return 0;
  } catch (error) {
    if (interrupt.stopped()) return await dieBySignal(interrupt);
    if (error instanceof UsageError) return usageFailure(error);
    process.stderr.write("dl apple-notes: " + errorMessage(error) + "\n");
    return 1;
  } finally {
    interrupt.close();
  }
}

function usageFailure(error: UsageError): number {
  process.stderr.write("dl apple-notes: " + error.message + "\nSee: dl apple-notes --help\n");
  return 2;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function runImport({ server, tokenFile }: ImportOptions, folder: string | undefined, signal: AbortSignal): Promise<number> {
  const client = createTansuClient(connection(server, await readFile(tokenFile, "utf8"))),
    progress = createProgressReporter(),
    report = await Effect.runPromise(Effect.gen(function* () {
      yield* checkCwebp;
      yield* client.info;
      return yield* importNotes(selectNotes(yield* notesApp.list, folder), {
        app: notesApp,
        client,
        toWebp: dataUrlToWebp,
        onProgress: (done, total) => progress.update({ phase: "Importing notes", done, total }),
      });
    }).pipe(Effect.ensuring(Effect.sync(() => progress.finish()))), { signal });
  process.stdout.write(describeReport(report));
  return report.problems.length > 0 ? 1 : 0;
}

function connection(server: string, token: string): TansuConnection {
  try {
    return parseConnection(server, token);
  } catch (error) {
    throw new UsageError("--server or --token-file cannot be used. " + errorMessage(error));
  }
}

export function folderCounts(notes: readonly NoteRef[]): string {
  const counts = new Map<string, { notes: number; locked: number }>();
  for (const { folder, locked } of notes) {
    const count = counts.get(folder) ?? { notes: 0, locked: 0 };
    counts.set(folder, { notes: count.notes + 1, locked: count.locked + (locked ? 1 : 0) });
  }
  return [...counts].map(([folder, count]) =>
    count.notes + "\t" + folder + (count.locked > 0 ? " (" + count.locked + " locked)" : "") + "\n").join("");
}

export function describeReport({ imported, importedBefore, locked, problems }: ImportReport): string {
  return [
    "Imported: " + imported,
    "Imported before: " + importedBefore,
    ...(locked.length > 0 ? ["Locked, not imported: " + locked.length, ...locked.map((name) => "  " + name)] : []),
    ...(problems.length > 0 ? ["Problems: " + problems.length, ...problems.map(({ note, message }) => "  " + note + ": " + message)] : []),
  ].join("\n") + "\n";
}
