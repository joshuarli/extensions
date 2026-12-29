import { runXshMediaBatch, type SendMediaResult } from "../../lib/xsh-tool.ts";
import { Schema } from "effect";
import { join } from "node:path";
import {
  type ChatgptArchive,
  type MediaJob,
  type MediaManifest,
} from "../../chatgpt-archive-core/src/index.ts";
import type { ProgressReporter } from "../../lib/progress.ts";
import type { ArchiveFs } from "./storage.ts";

export const MEDIA_DIRECTORY = "media";
export interface MediaDownloadDeps {
  readonly fs: ArchiveFs;
  readonly archive: ChatgptArchive;
  readonly reporter: ProgressReporter;
  readonly outputDir: string;
  readonly jobs: readonly MediaJob[];
  readonly maxMediaBytes: number;
  readonly signal?: AbortSignal;
}

export async function downloadMediaJobs(deps: MediaDownloadDeps): Promise<MediaManifest> {
  const { fs, reporter, jobs } = deps;
  const mediaDir = join(deps.outputDir, MEDIA_DIRECTORY);
  fs.mkdir(mediaDir);
  reporter.update({ phase: "media", done: 0, total: jobs.length });

  return fs.runMediaBatch(mediaDir, deps);
}

const count = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));
const assignment = Schema.Struct({ index: count, exists: Schema.Boolean });
const decodeStart = Schema.decodeUnknownSync(Schema.Array(assignment));
const decodeReceipt = Schema.decodeUnknownSync(Schema.Struct({
  index: count, done: count, next: Schema.NullOr(assignment),
}));
const decodeSummary = Schema.decodeUnknownSync(Schema.Struct({
  downloaded: count, skipped: count, failed: count,
  errors: Schema.Array(Schema.Struct({ id: Schema.String, error: Schema.String, preview: Schema.Boolean })),
  oversized: Schema.Array(Schema.String),
}));

export async function runMediaBatch(mediaDir: string, deps: MediaDownloadDeps): Promise<MediaManifest> {
  const { jobs, signal, maxMediaBytes, archive, reporter } = deps;
  async function worker(first: typeof assignment.Type, send: SendMediaResult) {
    let task: typeof assignment.Type | null = first;
    while (task && !signal?.aborted) {
      const { index } = task;
      const job = jobs[index];
      if (!job) throw new Error("Invalid attachment assignment.");
      let data: Uint8Array | null = null;
      let error: string | null = null;
      if (!task.exists) {
        try { data = await archive.getMediaBytes(job.path); }
        catch (failure) { error = failure instanceof Error ? failure.message : String(failure); }
        if (signal?.aborted) return;
      }
      const header = JSON.stringify({ index, length: data?.length ?? null, error });
      const body = data && maxMediaBytes > 0 && data.length > maxMediaBytes ? data.subarray(0, 2048) : data;
      const receipt = decodeReceipt(await send(header, body ?? undefined));
      if (receipt.index !== index) throw new Error("Unexpected attachment receipt.");
      reporter.update({ phase: "media", done: receipt.done, total: jobs.length, note: job.filename });
      task = receipt.next;
    }
  }
  const { summary: raw } = await runXshMediaBatch(
    "chatgpt/batch-media.xsh", [mediaDir, String(maxMediaBytes)], jobs.map(({ id, filename }) => ({ id, filename })),
    decodeStart, (plan, send) => plan.map(task => worker(task, send)),
  );
  const summary = decodeSummary(raw);
  const done = summary.downloaded + summary.failed + summary.skipped;
  if (summary.failed !== summary.errors.length || done > jobs.length || (!signal?.aborted && done !== jobs.length)) {
    throw new Error("Inconsistent attachment counts.");
  }
  return {
    ...summary,
    errors: summary.errors.map(({ id, error, preview }) => ({
      id, error: preview ? "media response is an error: " + error.slice(0, 200) : error,
    })),
    oversized: [...summary.oversized],
  };
}
