import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream/promises";
import { Schema } from "effect";
import { join } from "node:path";
import { type MediaJob } from "./fs-store.ts";
import { type MediaExportResult, type MediaExportProgress } from "../../x-archive-core/src/export-types.ts";
import { formatMediaSize } from "../../lib/media.ts";

const checkout = join(import.meta.dirname, "../..");
const count = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));
const decodePlan = Schema.decodeUnknownSync(Schema.Struct({ slots: Schema.Array(count), total: count }));
const decodeReceipt = Schema.decodeUnknownSync(Schema.Struct({
  slot: count, next: Schema.NullOr(count),
  progress: Schema.Struct({ total: count, downloaded: count, failed: count, skipped: count }),
}));
const decodeSummary = Schema.decodeUnknownSync(Schema.Struct({
  total: count, downloaded: count,
  failed: Schema.Array(Schema.Struct({ filename: Schema.String, error: Schema.String, publication: Schema.Boolean })),
  skipped: Schema.Array(Schema.Struct({ filename: Schema.String, bytes: count })),
  downloadedDetails: Schema.Array(Schema.Struct({
    filename: Schema.String, bytes: count, sha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  })),
}));

export const formatSize = formatMediaSize;

async function transferWorker(
  tempDir: string, slot: number, options: MediaDownloadOptions,
  jobs: readonly MediaJob[], first: number, publish: (slot: number, result: string) => Promise<number | null>,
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
    let index: number | null = first;
    while (!signal.aborted && index !== null) {
      const job = jobs[index];
      if (!job) throw new Error("Invalid media assignment.");
      yield JSON.stringify(job.url) + "\n";
      const reply = await results.next();
      if (signal.aborted) return;
      if (reply.done) throw new Error("Media download ended without a result.");
      index = await publish(slot, reply.value);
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
  resume?: boolean;
  onPlan?: (total: number) => void;
  onProgress?: (progress: MediaExportProgress) => void;
}

export async function downloadPostsMedia(
  jobs: readonly MediaJob[],
  options: MediaDownloadOptions,
): Promise<MediaExportResult> {
  const mediaDir = join(options.folder, "media");
  mkdirSync(mediaDir, { recursive: true });
  const tempDir = mkdtempSync(join(mediaDir, ".download-"));
  try {
    return await coordinate(tempDir, jobs, options);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

async function coordinate(tempDir: string, jobs: readonly MediaJob[], options: MediaDownloadOptions): Promise<MediaExportResult> {
  const { signal } = options;
  const child = spawn(join(checkout, "xsh/run"), [
    join(checkout, "x-profile/publish.xsh"), tempDir, options.resume ? "resume" : "all",
  ], { stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32" });
  const closed = new Promise<number | null | Error>(resolve => {
    child.once("error", resolve);
    child.once("close", resolve);
  });
  let problem = "";
  child.stderr.setEncoding("utf8").on("data", (line: string) => { problem += line; });
  child.stdin.once("error", () => child.kill());
  const replies = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const results = replies[Symbol.asyncIterator]();
  async function read(): Promise<unknown> {
    const reply = await results.next();
    if (reply.done) {
      const status = await closed;
      if (status instanceof Error) throw status;
      throw new Error(problem.trim() || "Media publisher ended without a result.");
    }
    return JSON.parse(reply.value);
  }
  async function publish(slot: number, result: string): Promise<number | null> {
    // Replies are ordered by submission. The worker cannot reuse its stage until acknowledged.
    child.stdin.write(result + "\n");
    const receipt = decodeReceipt(await read());
    if (receipt.slot !== slot) throw new Error("Unexpected media publication result.");
    options.onProgress?.(receipt.progress);
    return receipt.next;
  }
  try {
    child.stdin.write(JSON.stringify(jobs.map(job => job.filename)) + "\n");
    const plan = decodePlan(await read());
    options.onPlan?.(plan.total);
    const workers = plan.slots.map((first, slot) => transferWorker(tempDir, slot, options, jobs, first, publish));
    const settled = await Promise.allSettled(workers);
    const failure = settled.find(result => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
    child.stdin.end();
    const summary = decodeSummary(await read());
    const status = await closed;
    if (status instanceof Error) throw status;
    if (status !== 0) throw new Error(problem.trim() || "Media publisher failed.");
    const finished = summary.downloaded + summary.failed.length + summary.skipped.length;
    if (summary.total !== plan.total || summary.downloaded !== summary.downloadedDetails.length
        || finished > plan.total || (!signal.aborted && finished !== plan.total)) {
      throw new Error("Inconsistent media publication counts.");
    }
    return {
      ...summary, stopped: signal.aborted, skipped: [...summary.skipped], downloadedDetails: [...summary.downloadedDetails],
      failed: summary.failed.map(({ filename, error, publication }) => ({ filename, error: publication ? error.slice(0, 160) : error })),
    };
  } finally {
    replies.close();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  }
}
