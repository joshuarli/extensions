import { runMediaBatch } from "./media.ts";
import { existsSync, mkdirSync } from "node:fs";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createInterface } from "node:readline";
import { Schema } from "effect";
import { decodeArchiveState, encodeArchiveState, type ArchiveState, type ChatRef, type MediaJob, type MediaManifest, type TimeField } from "../../chatgpt-archive-core/src/index.ts";

const checkout = join(import.meta.dirname, "../..");
const outcome = Schema.Literals(["saved", "existing", "oversized"]);
const decodePublication = Schema.decodeUnknownSync(Schema.Union([
  Schema.Struct({ status: outcome }), Schema.Struct({ error: Schema.String }), Schema.Struct({ preview: Schema.String }),
]));

const decodeJob = Schema.decodeUnknownSync(Schema.Struct({
  id: Schema.String,
  filename: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._-]+-[0-9a-f]{8}\.bin$/u)),
  path: Schema.String,
}));

async function mediaJobs(path: string, signal?: AbortSignal): Promise<MediaJob[]> {
  if (signal?.aborted) return [];
  const child = spawn(join(checkout, "xsh/run"), [join(checkout, "chatgpt/plan-media.xsh"), path], {
    stdio: ["ignore", "pipe", "inherit"], detached: process.platform !== "win32",
  });
  const closed = new Promise<number | null | Error>(resolve => {
    child.once("error", resolve);
    child.once("close", resolve);
  });
  const stop = () => {
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
    if (process.platform === "win32") { child.kill(); return; }
    // A cold bootstrap can still be waiting on curl before it execs XSH.
    try { process.kill(-child.pid, "SIGTERM"); }
    catch { child.kill(); }
  };
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const jobs: MediaJob[] = [];
    for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
      if (!signal?.aborted) jobs.push(decodeJob(JSON.parse(line)));
    }
    const status = await closed;
    if (signal?.aborted) return [];
    if (status instanceof Error) throw status;
    if (status !== 0) throw new Error("Could not plan attachments from the local conversation archive.");
    return jobs;
  } finally {
    signal?.removeEventListener("abort", stop);
    if (child.exitCode === null && child.signalCode === null) stop();
    await closed;
  }
}

const count = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));
const recordTotals = Schema.Struct({ total: count, written: count, refreshed: count, skipped: count });
const decodeStep = Schema.decodeUnknownSync(Schema.Union([
  Schema.Struct({ index: count, total: count, written: count }), recordTotals,
]));

interface RecordPlan {
  chats: ChatRef[];
  window: { field: TimeField; since: number | null; until: number | null };
  limit: number | null;
}

function frame(source: string): string {
  return Buffer.byteLength(source) + "\n" + source;
}

async function writeRecords(
  path: string, plan: RecordPlan, start: (total: number) => void,
  read: (chat: ChatRef, done: number, total: number) => Promise<string | null>,
): Promise<typeof recordTotals.Type> {
  const child = spawn(join(checkout, "xsh/run"), [join(checkout, "chatgpt/append.xsh"), path], {
    stdio: ["pipe", "pipe", "inherit"], detached: process.platform !== "win32",
  });
  const closed = once(child, "close").then(([code]) => code, (error: unknown) => error);
  const replies = createInterface({ input: child.stdout, crlfDelay: Infinity });
  let summary: typeof recordTotals.Type | undefined;
  async function* frames() {
    yield frame(JSON.stringify(plan));
    let previous = -1;
    let sent = 0;
    let total: number | undefined;
    let stopped = false;
    for await (const line of replies) {
      const step = decodeStep(JSON.parse(line));
      if (total === undefined) {
        total = step.total;
        start(total);
      }
      if (step.total !== total || step.written !== sent) throw new Error("Conversation append was not confirmed.");
      if (!("index" in step)) {
        if ((!stopped && sent !== total) || step.refreshed > sent) throw new Error("Invalid conversation totals.");
        summary = step;
        return;
      }
      const chat = plan.chats[step.index];
      if (stopped || !chat || step.index <= previous || sent >= total) throw new Error("Invalid conversation selection.");
      previous = step.index;
      const body = await read(chat, sent, total);
      if (body === null) {
        stopped = true;
        yield "0\n";
      } else {
        sent++;
        yield frame(body);
      }
    }
    throw new Error("Conversation append was not confirmed.");
  }
  try {
    await pipeline(frames(), child.stdin);
    const status: unknown = await closed;
    if (status instanceof Error) throw status;
    if (status !== 0 || !summary) throw new Error("Conversation writer failed.");
    return summary;
  } finally {
    replies.close();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  }
}

const decodePrepared = Schema.decodeUnknownSync(Schema.Struct({
  outputDir: Schema.String,
  checkpoint: Schema.String,
}));

export interface Listing {
  readonly chats: ChatRef[];
  readonly pages: number;
  readonly enumerated: boolean;
}

interface RunDetails {
  counts: { written: number; refreshed: number; skipped: number };
  createdAt: string;
  since: string | null;
  until: string | null;
  timeField: TimeField;
  media: MediaManifest;
}

const decodeSummary = Schema.decodeUnknownSync(Schema.Struct({
  total: count,
  archived: count,
  undecodable: count,
  timeframe: Schema.String,
  progress: Schema.String,
  message: Schema.String,
}));

export interface ArchiveFs {
  writeRecords: typeof writeRecords;
  publish(dir: string, prior: ArchiveState, active: Listing, archived: Listing, stopped: boolean, details: RunDetails, onManifest: () => void): Promise<ReturnType<typeof decodeSummary>>;
  prepare(root: string, accountId: string, expected?: string): { outputDir: string; state: ArchiveState };
  runMediaBatch: typeof runMediaBatch;
  mediaJobs(path: string, signal?: AbortSignal): Promise<MediaJob[]>;
  mkdir(path: string): void;
  exists(path: string): boolean;
  saveAttachment(dir: string, filename: string, bytes: Uint8Array, limit: number): typeof outcome.Type;
}

const decodeAccounts = Schema.decodeUnknownSync(Schema.Array(Schema.String.check(Schema.isNonEmpty())));

export function knownAccountIds(root: string): readonly string[] {
  const result = execFileSync(join(checkout, "xsh/run"), [
    join(checkout, "chatgpt/accounts.xsh"), root,
  ], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return decodeAccounts(JSON.parse(result));
}

export function createNodeArchiveFs(): ArchiveFs {
  return {
    prepare(root, accountId, expected = accountId) {
      const result = execFileSync(join(checkout, "xsh/run"), [
        join(checkout, "chatgpt/prepare.xsh"), root, expected, accountId,
      ], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      const { outputDir, checkpoint } = decodePrepared(JSON.parse(result));
      const state = decodeArchiveState(checkpoint);
      if (!state || state.accountId !== accountId) throw new Error("Invalid archive checkpoint.");
      return { outputDir, state };
    },
    async publish(dir, prior, active, archived, stopped, details, onManifest) {
      const { counts, ...manifest } = details;
      const input = JSON.stringify({ prior: encodeArchiveState(prior), active, archived, stopped, counts, details: manifest });
      const result = spawnSync(join(checkout, "xsh/run"), [
        join(checkout, "chatgpt/summarize.xsh"), dir, prior.accountId,
      ], { encoding: "utf8", input, maxBuffer: 1024 * 1024 + 2 * Buffer.byteLength(input) });
      if (result.error) throw result.error;
      // The child emits the summary after the manifest rename, even if the checkpoint then fails.
      const summary = result.stdout ? decodeSummary(JSON.parse(result.stdout)) : null;
      if (summary) onManifest();
      if (result.status !== 0) throw new Error(result.stderr.trim() || "Archive publication failed.");
      if (!summary) throw new Error("Missing archive summary.");
      return summary;
    },
    mediaJobs,
    runMediaBatch,
    mkdir(path) {
      mkdirSync(path, { recursive: true });
    },
    writeRecords,
    exists(path) {
      return existsSync(path);
    },
    saveAttachment(dir, filename, bytes, limit) {
      // Oversized responses need only the error-body preview.
      const input = limit > 0 && bytes.length > limit ? bytes.subarray(0, 2048) : bytes;
      const result = execFileSync(join(checkout, "xsh/run"), [
        join(checkout, "chatgpt/save-media.xsh"), dir, filename, String(limit), String(bytes.length),
      ], { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
      const publication = decodePublication(JSON.parse(result));
      if ("error" in publication) throw new Error(publication.error);
      if ("preview" in publication) throw new Error("media response is an error: " + publication.preview.slice(0, 200));
      return publication.status;
    },
  };
}
