import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Schema } from "effect";
import { ArchiveSchema, type Archive } from "../../letterboxd-archive-core/src/model.ts";

export function archivePath(root: string, year: number, month: number): string {
  return join(root, "films-" + year + "-" + String(month).padStart(2, "0") + ".json");
}

export function emptyArchive(year: number, month: number): Archive {
  return { schemaVersion: 2, year, month, films: [], updatedAt: new Date().toISOString() };
}

export function readArchiveFile(path: string, year: number, month: number): Archive {
  if (!existsSync(path)) return emptyArchive(year, month);
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && "schemaVersion" in parsed && parsed.schemaVersion === 1) {
    return emptyArchive(year, month);
  }
  const archive = Schema.decodeUnknownSync(ArchiveSchema)(parsed);
  if (archive.year !== year || archive.month !== month) {
    throw new Error("Archive range does not match its file name: " + path);
  }
  return archive;
}

export function writeArchiveFile(path: string, archive: Archive): void {
  const temporary = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temporary, JSON.stringify(Schema.encodeSync(ArchiveSchema)(archive), null, 2) + "\n", { flag: "wx" });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}
