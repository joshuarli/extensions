import { readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { downloadRoot } from "../../lib/download-root.ts";
import { writeAtomicFile } from "../../lib/storage.ts";

export function stateRoot(): string {
  const base = process.env["X_ARCHIVE_STATE"] ?? process.env["XDG_STATE_HOME"] ?? join(homedir(), ".local", "state");
  return join(base, "x-archive");
}

export function storeDir(accountUserId: string): string {
  return join(stateRoot(), "stores", accountUserId);
}

export function stateDir(accountUserId: string): string {
  return join(stateRoot(), "state", accountUserId);
}

export function credentialsCachePath(): string {
  return join(stateRoot(), "credentials.json");
}

export function downloadsRoot(): string {
  if (process.env["X_ARCHIVE_DOWNLOADS"]) return process.env["X_ARCHIVE_DOWNLOADS"];
  return join(downloadRoot(), "x");
}

export function readJsonFile(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch {
    return null;
  }
}

export function writeJsonFile(path: string, value: unknown, mode: number = 0o600): void {
  writeAtomicFile(path, JSON.stringify(value, null, 2) + "\n", mode);
}
