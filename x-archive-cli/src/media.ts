import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  createReadStream,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream/promises";
import { Schema } from "effect";
import { join } from "node:path";
import { type MediaJob } from "./fs-store.ts";
import { type MediaExportResult, type MediaExportProgress } from "../../x-archive-core/src/export-types.ts";
import { formatMediaSize } from "../../lib/media.ts";
import { writeAtomicFile } from "../../lib/storage.ts";

const CONCURRENCY = 4;
const checkout = join(import.meta.dirname, "../..");
const bytes = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));
const decodeTransfer = Schema.decodeUnknownSync(Schema.Union([
  Schema.Struct({ status: Schema.Literal("downloaded"), bytes, sha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)) }),
  Schema.Struct({ status: Schema.Literal("skipped"), bytes }),
  Schema.Struct({ status: Schema.Literal("failed"), error: Schema.String }),
]));

export function filterCompletedMedia(jobs: readonly MediaJob[], folder: string): MediaJob[] {
  return jobs.filter((job) => !existsSync(join(folder, "media", job.filename)));
}

const MEDIA_INDEX_NAME = "media-index.json";

interface MediaIndex {
  bySha256: Record<string, string>;
}

function isSafeFilename(filename: string): boolean {
  return filename !== "" && filename !== "." && filename !== ".."
    && !filename.includes("/") && !filename.includes("\\") && !filename.includes("\0");
}

function loadMediaIndex(folder: string): MediaIndex {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(folder, MEDIA_INDEX_NAME), "utf8"));
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      const bySha256 = (parsed as { bySha256?: unknown }).bySha256;
      if (bySha256 !== null && typeof bySha256 === "object" && !Array.isArray(bySha256)) {
        const clean: Record<string, string> = {};
        for (const [hash, filename] of Object.entries(bySha256 as Record<string, unknown>)) {
          if (typeof hash === "string" && /^[0-9a-f]{64}$/u.test(hash) && typeof filename === "string" && isSafeFilename(filename)) {
            clean[hash] = filename;
          }
        }
        return { bySha256: clean };
      }
    }
  } catch { /* missing or corrupt index: rebuild from files */ }
  return { bySha256: {} };
}

function saveMediaIndex(folder: string, index: MediaIndex): void {
  writeAtomicFile(join(folder, MEDIA_INDEX_NAME), JSON.stringify(index) + "\n", 0o644);
}

async function hashFile(path: string): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  const hash = createHash("sha256");
  const stream = createReadStream(path);
  stream.on("data", (chunk: Buffer | string) => hash.update(chunk));
  stream.on("error", reject);
  stream.on("end", () => resolve(hash.digest("hex")));
  return promise;
}

/**
 * Replace a freshly downloaded file with a hardlink to an existing file with
 * the same SHA-256 — but only after re-hashing the peer. A stale index entry
 * (peer modified, replaced, or pointing at a path) never replaces verified
 * bytes with unverified ones. Returns the linked filename or null.
 */
async function linkDuplicateVerified(mediaDir: string, target: string, sha256: string, index: MediaIndex): Promise<string | null> {
  const peerName = index.bySha256[sha256];
  if (peerName === undefined || !isSafeFilename(peerName)) return null;
  if (peerName === target.split("/").at(-1)) return null;
  const peer = join(mediaDir, peerName);
  try {
    const peerStat = lstatSync(peer);
    if (!peerStat.isFile()) return null;
    const targetStat = lstatSync(target);
    if (peerStat.ino === targetStat.ino) return peerName;
  } catch {
    return null;
  }
  // Never trust the index: the peer must still hash to the expected digest.
  let peerDigest: string;
  try {
    peerDigest = await hashFile(peer);
  } catch {
    return null;
  }
  if (peerDigest !== sha256) return null;
  const temporary = join(mediaDir, ".dedup-" + process.pid + "-" + randomUUID() + ".tmp");
  try {
    linkSync(peer, temporary);
  } catch {
    return null;
  }
  try {
    renameSync(temporary, target);
    return peerName;
  } catch {
    rmSync(temporary, { force: true });
    return null;
  }
}

async function recordDownload(folder: string, mediaDir: string, target: string, sha256: string, index: MediaIndex): Promise<void> {
  const linked = await linkDuplicateVerified(mediaDir, target, sha256, index);
  if (linked === null) {
    index.bySha256[sha256] = target.split("/").at(-1)!;
    saveMediaIndex(folder, index);
  }
}

export const formatSize = formatMediaSize;

async function transferWorker(
  tempDir: string, slot: number, options: MediaDownloadOptions,
  next: () => MediaJob | undefined,
  publish: (job: MediaJob, result: ReturnType<typeof decodeTransfer>, staged: string) => Promise<void>,
): Promise<void> {
  const { signal, maxBytes } = options;
  if (signal.aborted) return;
  const child = spawn(join(checkout, "xsh/run"), [
    join(checkout, "x-profile/download.xsh"), tempDir, String(slot), String(maxBytes),
  ], { stdio: ["pipe", "pipe", "inherit"], detached: process.platform !== "win32" });
  const closed = new Promise<number | null | Error>(resolve => {
    child.once("error", resolve);
    child.once("close", resolve);
  });
  const stop = () => {
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
    // Only the parent publishes files and cleans staging. Stop blocked reads immediately.
    if (process.platform === "win32") { child.kill(); return; }
    try { process.kill(-child.pid, "SIGKILL"); }
    catch { child.kill("SIGKILL"); }
  };
  const replies = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const results = replies[Symbol.asyncIterator]();
  async function* requests() {
    while (!signal.aborted) {
      const job = next();
      if (!job) return;
      if (!isSafeFilename(job.filename)) throw new Error("Invalid media filename");
      yield JSON.stringify(job.url) + "\n";
      const reply = await results.next();
      if (signal.aborted) return;
      if (reply.done) throw new Error("Media download ended without a result.");
      await publish(job, decodeTransfer(JSON.parse(reply.value)), join(tempDir, String(slot)));
    }
  }
  signal.addEventListener("abort", stop, { once: true });
  try {
    await pipeline(requests(), child.stdin).catch(error => {
      if (!signal.aborted) throw error;
    });
    const status = await closed;
    if (signal.aborted) return;
    if (status instanceof Error) throw status;
    if (status !== 0) throw new Error("Media download worker failed.");
  } finally {
    signal.removeEventListener("abort", stop);
    replies.close();
    stop();
    await closed;
  }
}

export interface MediaDownloadOptions {
  folder: string;
  maxBytes: number;
  signal: AbortSignal;
  onProgress?: (progress: MediaExportProgress) => void;
}

export async function downloadPostsMedia(
  jobs: readonly MediaJob[],
  options: MediaDownloadOptions,
): Promise<MediaExportResult> {
  const { folder, signal } = options;
  const mediaDir = join(folder, "media");
  mkdirSync(mediaDir, { recursive: true });
  const mediaIndex = loadMediaIndex(folder);
  const tempDir = mkdtempSync(join(mediaDir, ".download-"));
  const failed: Array<{ filename: string; error: string }> = [];
  const skipped: Array<{ filename: string; bytes: number }> = [];
  const downloadedDetails: Array<{ filename: string; bytes: number; sha256: string }> = [];
  let downloaded = 0;
  let cursor = 0;
  const total = jobs.length;
  async function publish(job: MediaJob, result: ReturnType<typeof decodeTransfer>, staged: string) {
    const { filename } = job;
    if (result.status === "downloaded") {
      const target = join(mediaDir, filename);
      try {
        chmodSync(staged, 0o644 & ~process.umask());
        renameSync(staged, target);
        await recordDownload(folder, mediaDir, target, result.sha256, mediaIndex);
        downloaded += 1;
        downloadedDetails.push({ filename, bytes: result.bytes, sha256: result.sha256 });
      } catch (error) {
        failed.push({ filename, error: String(error instanceof Error ? error.message : error).slice(0, 160) });
      }
    } else if (result.status === "skipped") skipped.push({ filename, bytes: result.bytes });
    else failed.push({ filename, error: result.error });
    options.onProgress?.({ downloaded, failed: failed.length, skipped: skipped.length, total });
  }
  try {
    const workers = Array.from({ length: Math.min(CONCURRENCY, total) }, (_, slot) =>
      transferWorker(tempDir, slot, options, () => jobs[cursor++], publish));
    const settled = await Promise.allSettled(workers);
    const failure = settled.find((result) => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
  return { total, downloaded, failed, skipped, downloadedDetails, stopped: signal.aborted };
}
