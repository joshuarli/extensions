import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  createReadStream,
  existsSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type MediaJob } from "../../x-archive-core/src/media.ts";
import { type MediaExportResult, type MediaExportProgress } from "../../x-archive-core/src/export-types.ts";
import { formatMediaSize, isErrorContentType } from "../../lib/media.ts";

const CONCURRENCY = 4;
const MIN_BYTES = 512;
const MEDIA_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36",
  Referer: "https://x.com/",
};

type FetchResult =
  | { kind: "downloaded"; bytes: number; sha256: string }
  | { kind: "skipped"; bytes: number }
  | { kind: "failed"; error: string }
  | { kind: "interrupted" };

function fixPhotoUrl(url: string): string {
  const match = /^(https:\/\/pbs\.twimg\.com\/media\/[^?]+)\.(png|webp|gif)\?format=jpg(&name=orig)?$/u.exec(url);
  if (match) return match[1] + "." + match[2] + "?format=" + match[2] + "&name=orig";
  return url;
}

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
  const temporary = join(folder, MEDIA_INDEX_NAME + ".tmp." + process.pid + "." + randomUUID());
  const descriptor = openSync(temporary, "w", 0o644);
  try {
    writeSync(descriptor, Buffer.from(JSON.stringify(index) + "\n", "utf8"));
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
  try {
    renameSync(temporary, join(folder, MEDIA_INDEX_NAME));
  } catch (error) {
    try { rmSync(temporary, { force: true }); } catch { /* best effort */ }
    throw error;
  }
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

function writeAll(handle: number, buffer: Buffer): void {
  let written = 0;
  while (written < buffer.length) {
    const count = writeSync(handle, buffer, written, buffer.length - written);
    if (count === 0) throw new Error("short write to media temporary file");
    written += count;
  }
}

function placeFile(temporary: string, target: string): void {
  try {
    renameSync(temporary, target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    const staging = target + ".part";
    copyFileSync(temporary, staging);
    renameSync(staging, target);
  }
}

async function fetchOne(
  tempDir: string,
  folder: string,
  job: MediaJob,
  attempts: number,
  maxBytes: number,
  signal: AbortSignal,
  mediaIndex: MediaIndex,
): Promise<FetchResult> {
  const target = join(folder, "media", job.filename);
  let lastError = "unknown";
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (signal.aborted) return { kind: "interrupted" };
    let temporary: string | null = null;
    let handle: number | null = null;
    try {
      const response = await fetch(fixPhotoUrl(job.url), {
        headers: MEDIA_HEADERS,
        signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
        redirect: "follow",
      });
      const type = response.headers.get("content-type") ?? "";
      if (response.status !== 200) {
        void response.body?.cancel().catch(() => {});
        lastError = "HTTP " + response.status;
        continue;
      }
      if (isErrorContentType(type)) {
        void response.body?.cancel().catch(() => {});
        lastError = "error page served as " + (type || "unknown type");
        continue;
      }
      const declared = Number(response.headers.get("content-length"));
      if (maxBytes > 0 && Number.isFinite(declared) && declared > maxBytes) {
        void response.body?.cancel().catch(() => {});
        return { kind: "skipped", bytes: declared };
      }

      temporary = join(tempDir, job.filename + "." + attempt + ".tmp");
      handle = openSync(temporary, "w", 0o644);
      const reader = response.body?.getReader();
      if (!reader) {
        lastError = "empty response body";
        continue;
      }
      let total = 0;
      let tooLarge = false;
      let readError: string | null = null;
      const hash = createHash("sha256");
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = Buffer.from(value);
          if (maxBytes > 0 && total + chunk.length > maxBytes) {
            tooLarge = true;
            break;
          }
          writeAll(handle, chunk);
          hash.update(chunk);
          total += chunk.length;
        }
      } catch (error) {
        readError = String(error instanceof Error ? error.message : error).slice(0, 160);
      } finally {
        void reader.cancel().catch(() => {});
      }
      closeSync(handle);
      handle = null;
      if (readError) {
        lastError = readError;
        continue;
      }
      if (tooLarge) return { kind: "skipped", bytes: total };
      if (total < MIN_BYTES) {
        lastError = "suspiciously small body (" + total + " bytes)";
        continue;
      }
      mkdirSync(join(folder, "media"), { recursive: true });
      placeFile(temporary, target);
      temporary = null;
      const digest = hash.digest("hex");
      await recordDownload(folder, join(folder, "media"), target, digest, mediaIndex);
      return { kind: "downloaded", bytes: total, sha256: digest };
    } catch (error) {
      if (signal.aborted) return { kind: "interrupted" };
      lastError = String(error instanceof Error ? error.message : error).slice(0, 160);
    } finally {
      if (handle !== null) {
        closeSync(handle);
        handle = null;
      }
      if (temporary !== null) {
        try {
          unlinkSync(temporary);
        } catch { /* The temporary file is the thing we are removing. */ }
      }
    }
  }
  return { kind: "failed", error: lastError };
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
  const { folder, maxBytes, signal } = options;
  mkdirSync(join(folder, "media"), { recursive: true });
  const mediaIndex = loadMediaIndex(folder);
  const tempDir = mkdtempSync(join(tmpdir(), "x-archive-media-"));
  const failed: Array<{ filename: string; error: string }> = [];
  const skipped: Array<{ filename: string; bytes: number }> = [];
  const downloadedDetails: Array<{ filename: string; bytes: number; sha256: string }> = [];
  let downloaded = 0;
  let cursor = 0;
  let stopped = false;
  const total = jobs.length;
  try {
    const workers = Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, async () => {
      while (cursor < jobs.length && !signal.aborted) {
        const index = cursor;
        cursor += 1;
        const job = jobs[index]!;
        const result = await fetchOne(tempDir, folder, job, 3, maxBytes, signal, mediaIndex);
        if (result.kind === "downloaded") {
          downloaded += 1;
          downloadedDetails.push({ filename: job.filename, bytes: result.bytes, sha256: result.sha256 });
        }
        else if (result.kind === "skipped") skipped.push({ filename: job.filename, bytes: result.bytes });
        else if (result.kind === "interrupted") { stopped = true; break; }
        else failed.push({ filename: job.filename, error: result.error });
        options.onProgress?.({ downloaded, failed: failed.length, skipped: skipped.length, total });
      }
    });
    const settled = await Promise.allSettled(workers);
    const failure = settled.find((result) => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
  return { total, downloaded, failed, skipped, downloadedDetails, stopped: stopped || signal.aborted };
}
