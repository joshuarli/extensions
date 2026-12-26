import { closeSync, lstatSync, openSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

export function lockArchiveFile(path: string, timeoutMs = 0): () => void {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0) throw new RangeError("Invalid archive lock timeout");
  // Never open and close another descriptor of an existing lock inode:
  // POSIX would release any record locks SQLite holds on it in this process.
  try {
    closeSync(openSync(path, "ax", 0o600));
  } catch (error) {
    if (typeof error !== "object" || error === null || !("code" in error) || error.code !== "EEXIST" ||
      !lstatSync(path).isFile()) throw error;
  }
  const lock = new DatabaseSync(path);
  try {
    if (timeoutMs > 0) lock.exec("PRAGMA busy_timeout = " + timeoutMs);
    lock.exec("BEGIN IMMEDIATE");
  } catch (cause) {
    lock.close();
    throw new Error("Cannot lock archive at " + path, { cause });
  }
  return () => lock.close();
}
