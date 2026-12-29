import {
  appendFileSync,
  createReadStream,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createInterface } from "node:readline";
import { Schema } from "effect";
import { decodeArchiveState, encodeArchiveState, type ArchiveState, type ChatRef, type MediaJob, type MediaManifest, type TimeField } from "../../chatgpt-archive-core/src/index.ts";
import { writeAtomicFile } from "../../lib/storage.ts";

const checkout = join(import.meta.dirname, "../..");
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

export interface PendingRecord {
  readonly chat: ChatRef;
  readonly body: string;
}

async function appendRecords(path: string, records: AsyncIterable<PendingRecord>): Promise<void> {
  const child = spawn(join(checkout, "xsh/run"), [join(checkout, "chatgpt/append.xsh"), path], {
    stdio: ["pipe", "pipe", "inherit"], detached: process.platform !== "win32",
  });
  const closed = once(child, "close").then(([code]) => code, (error: unknown) => error);
  const replies = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const acknowledgments = replies[Symbol.asyncIterator]();
  async function* frames() {
    let count = 0;
    for await (const { chat, body } of records) {
      const line = JSON.stringify(chat) + "\n" + body;
      yield Buffer.byteLength(line) + "\n" + line;
      const reply = await acknowledgments.next();
      count++;
      if (reply.done || reply.value !== String(count)) throw new Error("Conversation append was not confirmed.");
    }
  }
  try {
    await pipeline(frames(), child.stdin);
    const status: unknown = await closed;
    if (status instanceof Error) throw status;
    if (status !== 0) throw new Error("Conversation writer failed.");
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
  createdAt: string;
  since: string | null;
  until: string | null;
  timeField: TimeField;
  media: MediaManifest;
}

const count = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));
const decodeSummary = Schema.decodeUnknownSync(Schema.Struct({
  total: count,
  archived: count,
  undecodable: count,
  manifest: Schema.String,
  checkpoint: Schema.String,
}));

const decodeManifest = Schema.decodeUnknownSync(Schema.Struct({
  format: Schema.Literal("chatgpt-archive"),
  version: Schema.Literal(1),
  accountId: Schema.String, createdAt: Schema.String,
  since: Schema.NullOr(Schema.String), until: Schema.NullOr(Schema.String),
  timeField: Schema.Literals(["created", "updated"]),
  total: count, archived: count,
  sha256OfRecords: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)),
  media: Schema.Struct({
    downloaded: count, failed: count, skipped: count,
    errors: Schema.Array(Schema.Struct({ id: Schema.String, error: Schema.String })),
    oversized: Schema.Array(Schema.String),
  }),
}));

const decodeSelection = Schema.decodeUnknownSync(Schema.Struct({
  todo: Schema.Array(Schema.Struct({ index: count, refresh: Schema.Boolean })),
  skipped: count,
}));

export interface ArchiveFs {
  select(path: string, chats: ChatRef[], window: {
    field: TimeField; since: number | null; until: number | null;
  }, limit: number | null): ReturnType<typeof decodeSelection>;
  summarize(dir: string, prior: ArchiveState, active: Listing, archived: Listing, stopped: boolean, details: RunDetails): Promise<ReturnType<typeof decodeSummary>>;
  prepare(root: string, accountId: string, expected?: string): { outputDir: string; state: ArchiveState };
  mediaJobs(path: string, signal?: AbortSignal): Promise<MediaJob[]>;
  mkdir(path: string): void;
  readText(path: string): string | null;
  /** Stream lines without materializing the whole file. */
  readLines(path: string): AsyncIterable<string>;
  appendRecords(path: string, records: AsyncIterable<PendingRecord>): Promise<void>;
  appendText(path: string, text: string): void;
  writeText(path: string, text: string): void;
  writeAtomicText(path: string, text: string): void;
  exists(path: string): boolean;
  writeBytes(path: string, bytes: Uint8Array): void;
  rename(from: string, to: string): void;
  /** Publish a derived file, replacing any previous version. */
  replace(from: string, to: string): void;
  remove(path: string): void;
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
    select(path, chats, window, limit) {
      const input = JSON.stringify({ chats, window, limit });
      const result = execFileSync(join(checkout, "xsh/run"), [
        join(checkout, "chatgpt/select.xsh"), path,
      ], {
        encoding: "utf8", input, stdio: ["pipe", "pipe", "pipe"],
        // Each selected position is shorter than its original listing row.
        maxBuffer: Buffer.byteLength(input) + 1024,
      });
      const selection = decodeSelection(JSON.parse(result));
      let previous = -1;
      for (const { index } of selection.todo) {
        if (index <= previous || index >= chats.length) throw new Error("Invalid conversation selection.");
        previous = index;
      }
      return selection;
    },
    async summarize(dir, prior, active, archived, stopped, details) {
      const input = JSON.stringify({ prior: encodeArchiveState(prior), active, archived, stopped, details });
      const result = execFileSync(join(checkout, "xsh/run"), [
        join(checkout, "chatgpt/summarize.xsh"), dir, prior.accountId,
      ], {
        encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
        input,
        // Both files travel as JSON strings. Allow for escaping and per-entry indentation.
        maxBuffer: 4096 + Buffer.byteLength(input) * 2 + 128 * (details.media.errors.length + details.media.oversized.length),
      });
      const summary = decodeSummary(JSON.parse(result));
      const manifest = decodeManifest(JSON.parse(summary.manifest));
      if (manifest.accountId !== prior.accountId || manifest.total !== summary.total || manifest.archived !== summary.archived) {
        throw new Error("Invalid archive manifest.");
      }
      const next = decodeArchiveState(summary.checkpoint);
      if (!next || next.accountId !== prior.accountId) throw new Error("Invalid archive checkpoint.");
      return summary;
    },
    mediaJobs,
    mkdir(path) {
      mkdirSync(path, { recursive: true });
    },
    readText(path) {
      try {
        return readFileSync(path, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    },
    async *readLines(path) {
      const stream = createReadStream(path, { encoding: "utf8" });
      let buffer = "";
      for await (const chunk of stream) {
        buffer += chunk as string;
        let newline = buffer.indexOf("\n");
        while (newline !== -1) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          if (line !== "") yield line;
          newline = buffer.indexOf("\n");
        }
      }
      if (buffer !== "") yield buffer;
    },
    appendRecords,
    appendText(path, text) {
      appendFileSync(path, text, { mode: 0o600 });
    },
    writeText(path, text) {
      writeFileSync(path, text, { mode: 0o600 });
    },
    writeAtomicText(path, text) {
      writeAtomicFile(path, text, 0o600);
    },
    exists(path) {
      return existsSync(path);
    },
    writeBytes(path, bytes) {
      writeFileSync(path, bytes, { mode: 0o600 });
    },
    rename(from, to) {
      try {
        linkSync(from, to);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
          throw new Error("Refusing to overwrite existing media file: " + to);
        }
        throw error;
      }
      unlinkSync(from);
    },
    replace(from, to) {
      renameSync(from, to);
    },
    remove(path) {
      try {
        unlinkSync(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    },
  };
}
