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

function writeAllSync(descriptor: number, bytes: Uint8Array): void {
  let offset = 0;
  while (offset < bytes.length) {
    const written = writeSync(descriptor, bytes, offset, bytes.length - offset);
    if (written === 0) throw new Error("Short write while publishing file.");
    offset += written;
  }
}

/**
 * Atomic file publication: write to a unique sibling temp file, fsync,
 * then rename over the destination. Only an exclusively created stage
 * is cleaned on failure, and the parent directory is fsynced after rename.
 * A collision or concurrent writer cannot clobber another writer's staging.
 */
export function writeAtomicFile(path: string, data: Uint8Array | string, mode = 0o600): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp.${process.pid}.${randomUUID()}`;
  // A normal view is safe to write synchronously without copying its payload.
  // Preserve the prior snapshot copy for backing memory shared with another worker.
  const bytes = typeof data === "string" ? Buffer.from(data, "utf8")
    : data.buffer instanceof SharedArrayBuffer ? Buffer.from(data) : data;
  let descriptor: number | undefined,
    ownsTemporary = false;
  try {
    descriptor = openSync(temporary, "wx", mode);
    ownsTemporary = true;
    writeAllSync(descriptor, bytes);
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    renameSync(temporary, path);
  } catch (error) {
    if (descriptor !== undefined) {
      try { closeSync(descriptor); } catch { /* already closed */ }
    }
    if (ownsTemporary) {
      try { rmSync(temporary, { force: true }); } catch { /* best effort */ }
    }
    throw error;
  }
  fsyncDirectory(dirname(path));
}
