import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from "node:fs";
import { dirname } from "node:path";

/** Best-effort fsync of a directory so a rename survives a crash. */
function fsyncDirectory(path: string): void {
  try {
    const descriptor = openSync(path, "r");
    try {
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
  } catch { /* directory fsync is unsupported on some filesystems */ }
}

function writeAllSync(descriptor: number, bytes: Buffer): void {
  let offset = 0;
  while (offset < bytes.length) {
    const written = writeSync(descriptor, bytes, offset, bytes.length - offset);
    if (written === 0) throw new Error("Short write while publishing file.");
    offset += written;
  }
}

/**
 * Atomic file publication: write to a unique sibling temp file, fsync,
 * then rename over the destination. The temp file is removed on every
 * failure path, and the parent directory is fsynced after the rename.
 * Unlike the per-package variants this fsyncs the file and uses a unique
 * temp name so concurrent writers do not clobber each other's staging.
 */
export function writeAtomicFile(path: string, data: Uint8Array | string, mode = 0o600): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp.${process.pid}.${randomUUID()}`;
  const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
  let descriptor: number | undefined;
  try {
    descriptor = openSync(temporary, "w", mode);
    writeAllSync(descriptor, bytes);
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    renameSync(temporary, path);
  } catch (error) {
    if (descriptor !== undefined) {
      try { closeSync(descriptor); } catch { /* already closed */ }
    }
    try { rmSync(temporary, { force: true }); } catch { /* best effort */ }
    throw error;
  }
  fsyncDirectory(dirname(path));
}
