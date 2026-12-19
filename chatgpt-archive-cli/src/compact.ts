import type { ChatgptArchive } from "../../chatgpt-archive-core/src/index.ts";
import type { ArchiveFs } from "./storage.ts";

export interface CompactionResult {
  readonly kept: number;
  readonly dropped: number;
  readonly keptBytes: number;
  readonly originalBytes: number;
}

/**
 * Rewrite `records.jsonl` keeping only the newest line per conversation id.
 * Appends are last-line-wins, so older versions are dead weight once a newer
 * line exists. Streams the input once, holds one line per id, and publishes
 * the result atomically — a crash leaves either the old or the new file.
 * Malformed lines are dropped and counted; their ids are not resurrected.
 */
export async function compactRecords(
  fs: ArchiveFs,
  recordsPath: string,
  archive: ChatgptArchive,
): Promise<CompactionResult> {
  const newest = new Map<string, string>();
  let originalBytes = 0;
  let seen = 0;
  for await (const line of fs.readLines(recordsPath)) {
    originalBytes += Buffer.byteLength(line) + 1;
    seen++;
    const record = archive.decodeRecordLine(line);
    if (record !== null) newest.set(record.id, line);
  }
  let keptBytes = 0;
  await fs.rewriteLines(recordsPath, (emit) => {
    for (const line of newest.values()) {
      emit(line);
      keptBytes += Buffer.byteLength(line) + 1;
    }
  });
  return { kept: newest.size, dropped: seen - newest.size, keptBytes, originalBytes };
}
