import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream/promises";
import { Schema } from "effect";
import { join } from "node:path";
import { type MediaJob } from "./fs-store.ts";
import { type MediaExportResult, type MediaExportProgress } from "../../x-archive-core/src/export-types.ts";
import { formatMediaSize } from "../../lib/media.ts";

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

function isSafeFilename(filename: string): boolean {
  return filename !== "" && filename !== "." && filename !== ".."
    && !filename.includes("/") && !filename.includes("\\") && !filename.includes("\0");
}

const decodeReceipt = Schema.decodeUnknownSync(Schema.Struct({
  slot: Schema.Number.check(Schema.isInt()), error: Schema.NullOr(Schema.String),
}));

function startPublisher(tempDir: string) {
  const child = spawn(join(checkout, "xsh/run"), [join(checkout, "x-profile/publish.xsh"), tempDir], {
    stdio: ["pipe", "pipe", "inherit"], detached: process.platform !== "win32",
  });
  const closed = new Promise<number | null | Error>(resolve => {
    child.once("error", resolve);
    child.once("close", resolve);
  });
  child.stdin.once("error", () => child.kill());
  const replies = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const results = replies[Symbol.asyncIterator]();
  return {
    async publish(slot: number, filename: string, sha256: string) {
      // Each worker holds its staging slot until its ordered reply arrives.
      child.stdin.write(JSON.stringify({ slot, filename, sha256 }) + "\n");
      const reply = await results.next();
      if (reply.done) throw new Error("Media publication ended without a result.");
      const receipt = decodeReceipt(JSON.parse(reply.value));
      if (receipt.slot !== slot) throw new Error("Unexpected media publication result.");
      return receipt.error;
    },
    async finish() {
      child.stdin.end();
      const status = await closed;
      replies.close();
      if (status instanceof Error) throw status;
      if (status !== 0) throw new Error("Media publisher failed.");
    },
  };
}

export const formatSize = formatMediaSize;

async function transferWorker(
  tempDir: string, slot: number, options: MediaDownloadOptions,
  next: () => MediaJob | undefined,
  publish: (job: MediaJob, result: ReturnType<typeof decodeTransfer>, slot: number) => Promise<void>,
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
    // The separate publisher can finish committed transfers while blocked reads stop.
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
      await publish(job, decodeTransfer(JSON.parse(reply.value)), slot);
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
  const tempDir = mkdtempSync(join(mediaDir, ".download-"));
  const failed: Array<{ filename: string; error: string }> = [];
  const skipped: Array<{ filename: string; bytes: number }> = [];
  const downloadedDetails: Array<{ filename: string; bytes: number; sha256: string }> = [];
  let downloaded = 0;
  let cursor = 0;
  const total = jobs.length;
  let publisher: ReturnType<typeof startPublisher> | undefined;
  async function publish(job: MediaJob, result: ReturnType<typeof decodeTransfer>, slot: number) {
    const { filename } = job;
    if (result.status === "downloaded") {
      publisher ??= startPublisher(tempDir);
      const error = await publisher.publish(slot, filename, result.sha256);
      if (error !== null) failed.push({ filename, error: error.slice(0, 160) });
      else {
        downloaded += 1;
        downloadedDetails.push({ filename, bytes: result.bytes, sha256: result.sha256 });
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
    try { await publisher?.finish(); }
    finally { rmSync(tempDir, { recursive: true, force: true }); }
  }
  return { total, downloaded, failed, skipped, downloadedDetails, stopped: signal.aborted };
}
