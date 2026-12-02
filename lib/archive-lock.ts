import { closeSync, openSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

export function lockArchiveFile(path: string): () => void {
  closeSync(openSync(path, "a", 0o600));
  const lock = new DatabaseSync(path);
  try {
    lock.exec("BEGIN IMMEDIATE");
  } catch (cause) {
    lock.close();
    throw new Error("Cannot lock archive at " + path, { cause });
  }
  return () => lock.close();
}
