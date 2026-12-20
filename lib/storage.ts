import { createHash, randomUUID } from "node:crypto";
import { closeSync, createReadStream, fsyncSync, mkdirSync, openSync, renameSync, rmSync, statfsSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { execFileSync } from "node:child_process";

export interface DiskBudget {
  readonly requiredBytes: number;
  readonly reserveBytes: number;
}

/**
 * Free bytes at `path`, or throw when it cannot be determined. Budgeted
 * operations fail closed: an unknown free-space value must never be read
 * as "plenty".
 */
export function freeBytes(path: string): number {
  try {
    const stats = statfsSync(path) as { bavail: number; bsize: number };
    if (Number.isFinite(stats.bavail) && Number.isFinite(stats.bsize) && stats.bavail >= 0 && stats.bsize > 0) {
      return stats.bavail * stats.bsize;
    }
  } catch { /* fall through to df */ }
  try {
    const out = execFileSync("df", ["-k", path], { encoding: "utf8" });
    const line = out.trim().split("\n").at(-1);
    const availKb = Number(line?.split(/\s+/u).at(3));
    if (Number.isFinite(availKb) && availKb >= 0) return availKb * 1024;
  } catch { /* unknown */ }
  throw new Error("Cannot determine free disk space at " + path + ". Refusing to assume space is available.");
}

/** Throws when free space is below requiredBytes + reserveBytes. */
export function requireDiskBudget(path: string, budget: DiskBudget): void {
  const available = freeBytes(path);
  const needed = budget.requiredBytes + budget.reserveBytes;
  if (available < needed) {
    throw new Error(`Insufficient disk space at ${path}: ${available} bytes free, ${needed} required (${budget.requiredBytes} payload + ${budget.reserveBytes} reserve).`);
  }
}

/** Best-effort fsync of a directory so a rename survives a crash. */
export function fsyncDirectory(path: string): void {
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

/** Streaming SHA-256 of a file; never loads the whole file into memory. */
export async function sha256File(path: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, { signal, highWaterMark: 1024 * 1024 })) {
    if (!Buffer.isBuffer(chunk)) throw new Error("Expected binary chunk while hashing: " + path);
    hash.update(chunk);
  }
  return hash.digest("hex");
}

export interface BenchmarkReceipt {
  readonly tool: string;
  readonly revision: string;
  readonly node: string;
  readonly platform: string;
  readonly arch: string;
  readonly startedAt: string;
  readonly durationMs: number;
  readonly peakRssMiB: number;
  readonly [key: string]: unknown;
}

function peakRssMiB(): number {
  // process.resourceUsage().maxRSS is the process peak in KiB on POSIX;
  // fall back to the current RSS only when the runtime does not report it.
  const usage = process.resourceUsage();
  const peakKiB = usage.maxRSS;
  if (Number.isFinite(peakKiB) && peakKiB > 0) return Math.round(peakKiB / 1024);
  return Math.round(process.memoryUsage().rss / 1048576);
}

export function benchmarkReceipt(tool: string, durationMs: number, extra: Record<string, unknown> = {}): BenchmarkReceipt {
  let revision = "unknown";
  try {
    revision = execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch { /* not a git checkout */ }
  return {
    tool,
    revision,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    startedAt: new Date().toISOString(),
    durationMs: Math.round(durationMs),
    peakRssMiB: peakRssMiB(),
    ...extra,
  };
}

/** Tracks the maximum RSS observed across `sample()` calls. */
export class PeakRssTracker {
  private peakMiB: number;

  constructor() {
    this.peakMiB = Math.round(process.memoryUsage().rss / 1048576);
  }

  sample(): number {
    this.peakMiB = Math.max(this.peakMiB, Math.round(process.memoryUsage().rss / 1048576));
    return this.peakMiB;
  }

  get peakMiBValue(): number {
    return this.peakMiB;
  }

  receipt(tool: string, durationMs: number, extra: Record<string, unknown> = {}): BenchmarkReceipt {
    return { ...benchmarkReceipt(tool, durationMs, extra), peakRssMiB: this.sample() };
  }
}

/** Bounded LRU keyed by string. Insertion-ordered; hits promote, overflow evicts the oldest. */
export class LruCache<V> {
  private readonly entries = new Map<string, V>();
  private readonly capacity: number;

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity <= 0) throw new Error("LruCache capacity must be a positive integer.");
    this.capacity = capacity;
  }

  get(key: string): V | undefined {
    const value = this.entries.get(key);
    if (value !== undefined) {
      this.entries.delete(key);
      this.entries.set(key, value);
    }
    return value;
  }

  set(key: string, value: V): void {
    this.entries.delete(key);
    this.entries.set(key, value);
    if (this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}

/** Parse a human size like `512MiB`, `2GiB`, or `100MB` into bytes. */
export function parseSize(value: string): number {
  const match = /^(\d+(?:\.\d+)?)\s*(b|kb|kib|mb|mib|gb|gib)?$/iu.exec(value.trim());
  if (!match) throw new Error(`Invalid size: ${value}`);
  const amount = Number(match[1]);
  const unit = (match[2] ?? "b").toLowerCase();
  const multipliers: Record<string, number> = { b: 1, kb: 1000, kib: 1024, mb: 1000 ** 2, mib: 1024 ** 2, gb: 1000 ** 3, gib: 1024 ** 3 };
  const bytes = amount * (multipliers[unit] ?? 1);
  if (!Number.isFinite(bytes) || bytes < 0) throw new Error(`Invalid size: ${value}`);
  return Math.floor(bytes);
}
