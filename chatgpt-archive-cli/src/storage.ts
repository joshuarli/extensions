import {
  appendFileSync,
  createReadStream,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Schema } from "effect";
import { decodeArchiveState, encodeArchiveState, type ArchiveState, type ChatRef, type MediaJob } from "../../chatgpt-archive-core/src/index.ts";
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

const decodePrepared = Schema.decodeUnknownSync(Schema.Struct({
  outputDir: Schema.String,
  checkpoint: Schema.String,
}));

export interface Listing {
  readonly chats: ChatRef[];
  readonly pages: number;
  readonly enumerated: boolean;
}

interface ArchiveSummary {
  total: number;
  archived: number;
  undecodable: number;
  sha256OfRecords: string;
  next: ArchiveState;
}

const count = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));
const decodeSummary = Schema.decodeUnknownSync(Schema.Struct({
  total: count,
  archived: count,
  undecodable: count,
  sha256OfRecords: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)),
  checkpoint: Schema.String,
}));

export interface ArchiveFs {
  summarize(dir: string, prior: ArchiveState, active: Listing, archived: Listing, stopped: boolean): Promise<ArchiveSummary>;
  prepare(root: string, accountId: string, expected?: string): { outputDir: string; state: ArchiveState };
  mediaJobs(path: string, signal?: AbortSignal): Promise<MediaJob[]>;
  mkdir(path: string): void;
  readText(path: string): string | null;
  /** Stream lines without materializing the whole file. */
  readLines(path: string): AsyncIterable<string>;
  appendText(path: string, text: string): void;
  writeText(path: string, text: string): void;
  writeAtomicText(path: string, text: string): void;
  listDirs(path: string): readonly string[];
  exists(path: string): boolean;
  writeBytes(path: string, bytes: Uint8Array): void;
  rename(from: string, to: string): void;
  /** Publish a derived file, replacing any previous version. */
  replace(from: string, to: string): void;
  remove(path: string): void;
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
    async summarize(dir, prior, active, archived, stopped) {
      const result = execFileSync(join(checkout, "xsh/run"), [
        join(checkout, "chatgpt/summarize.xsh"), dir, prior.accountId,
      ], {
        encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
        input: JSON.stringify({ prior: encodeArchiveState(prior), active, archived, stopped }),
      });
      const { checkpoint, ...summary } = decodeSummary(JSON.parse(result));
      const next = decodeArchiveState(checkpoint);
      if (!next || next.accountId !== prior.accountId) throw new Error("Invalid archive checkpoint.");
      return { ...summary, next };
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
    appendText(path, text) {
      appendFileSync(path, text, { mode: 0o600 });
    },
    writeText(path, text) {
      writeFileSync(path, text, { mode: 0o600 });
    },
    writeAtomicText(path, text) {
      writeAtomicFile(path, text, 0o600);
    },
    listDirs(path) {
      try {
        return readdirSync(path, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw error;
      }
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

export function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.filter((line) => line.length > 0);
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
