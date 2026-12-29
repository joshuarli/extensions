import { parseCliArgs, UsageError, type ArgSchema } from "../../lib/cli.ts";
import { DEFAULT_MAX_MEDIA_BYTES, parseMediaSize } from "../../lib/media.ts";
import { downloadRoot } from "../../lib/download-root.ts";
import type { Command } from "../src/args.ts";
import { join } from "node:path";
import { splitRecord, mergeRecord, canonicalNodeJson, type NodeVersion } from "../../chatgpt-archive-core/src/nodes.ts";
import { canonicalizeJson } from "../../chatgpt-archive-core/src/hash.ts";
import { appendFileSync, createReadStream, linkSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { createNodeArchiveFs, type ArchiveFs } from "../src/storage.ts";

export interface ReferenceFiles {
  rename(from: string, to: string): void;
  remove(path: string): void;
  readText(path: string): string | null;
  /** Stream lines without materializing the whole file. */
  readLines(path: string): AsyncIterable<string>;
  appendText(path: string, text: string): void;
  writeText(path: string, text: string): void;
  /** Publish a derived file, replacing any previous version. */
  replace(from: string, to: string): void;
}

export function createDiskFixture(): ArchiveFs & ReferenceFiles {
  return {
    ...createNodeArchiveFs(),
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
    remove(path) {
      try {
        unlinkSync(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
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
    replace(from, to) {
      renameSync(from, to);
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

export interface DedupSummary {
  nodes: number;
  versions: number;
  quarantined: number;
}

/**
 * Build a lossless, content-addressed view of `records.jsonl`:
 *   nodes.jsonl    — one line per unique mapping node, keyed by content hash
 *   versions.jsonl — one line per record version, referencing node hashes
 *   quarantine.jsonl — lines that could not be decoded or split (kept, never dropped)
 * `records.jsonl` itself is never modified. The derived index files are
 * written to `.part` files and atomically replaced individually only after
 * the input is fully consumed. An interrupted read leaves the previous
 * indexes intact. Memory is bounded by the largest single
 * record plus the set of distinct node hashes.
 */
export async function buildDedupIndex(fs: ArchiveFs & ReferenceFiles, outputDir: string, decodeRecordLine: (line: string) => { id: string; createdMs: number; updatedMs: number; recordSha256: string; record: unknown } | null): Promise<DedupSummary> {
  const nodesPart = join(outputDir, "nodes.jsonl.part");
  const versionsPart = join(outputDir, "versions.jsonl.part");
  const quarantinePart = join(outputDir, "quarantine.jsonl.part");
  fs.mkdir(outputDir);
  const seenNodes = new Set<string>();
  let nodeCount = 0;
  let versionCount = 0;
  let quarantined = 0;
  const quarantine = (line: string, reason: string): void => {
    quarantined++;
    fs.appendText(quarantinePart, JSON.stringify({ reason, line }) + "\n");
  };
  try {
    fs.writeText(nodesPart, "");
    fs.writeText(versionsPart, "");
    fs.writeText(quarantinePart, "");
    for await (const line of fs.readLines(join(outputDir, "records.jsonl"))) {
      const decoded = decodeRecordLine(line);
      if (decoded === null) {
        quarantine(line, "decode-failed");
        continue;
      }
      let split;
      try {
        split = await splitRecord(decoded.record);
      } catch {
        quarantine(line, "split-failed");
        continue;
      }
      for (const entry of split.nodes) {
        if (!seenNodes.has(entry.hash)) {
          seenNodes.add(entry.hash);
          nodeCount++;
          fs.appendText(nodesPart, JSON.stringify({ hash: entry.hash, node: JSON.parse(canonicalNodeJson(entry.node)) }) + "\n");
        }
      }
      versionCount++;
      fs.appendText(versionsPart, JSON.stringify({
        id: decoded.id,
        recordSha256: decoded.recordSha256,
        createdMs: decoded.createdMs,
        updatedMs: decoded.updatedMs,
        nodes: split.version.nodes,
        extra: split.version.extra,
        ...(split.version.currentNode !== undefined ? { currentNode: split.version.currentNode } : {}),
      }) + "\n");
    }
    fs.replace(nodesPart, join(outputDir, "nodes.jsonl"));
    fs.replace(versionsPart, join(outputDir, "versions.jsonl"));
    const quarantinePath = join(outputDir, "quarantine.jsonl");
    if (quarantined > 0) {
      fs.replace(quarantinePart, quarantinePath);
    } else {
      fs.remove(quarantinePath);
    }
  } finally {
    // An interrupted read must not publish partial indexes; publication
    // can also fail, so clean up temporary files on either path.
    for (const part of [nodesPart, versionsPart, quarantinePart]) {
      try { fs.remove(part); } catch { /* best effort */ }
    }
  }
  return { nodes: nodeCount, versions: versionCount, quarantined };
}

/** Verify a rebuilt version against the original record line. */
export function verifyVersion(version: NodeVersion, nodes: ReadonlyMap<string, unknown>, originalRecord: unknown): boolean {
  try {
    const rebuilt = mergeRecord(version, nodes);
    return JSON.stringify(canonicalizeJson(rebuilt)) === JSON.stringify(canonicalizeJson(originalRecord));
  } catch {
    return false;
  }
}

export async function hashDedupFiles(fs: ArchiveFs & ReferenceFiles, outputDir: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const name of ["nodes.jsonl", "versions.jsonl"]) {
    const content = fs.readText(join(outputDir, name)) ?? "";
    result[name] = await sha256Hex(content);
  }
  return result;
}

export const USAGE = `dl chatgpt — download ChatGPT conversations to your machine

Usage:
  dl chatgpt download [options]
  dl chatgpt dedup [--out DIR]

Dedup rebuilds the derived indexes from saved records offline; it does not
modify records.jsonl or connect to the browser.

Options:
  --since ISO            only archive chats at or after this ISO-8601 timestamp
  --until ISO            only archive chats at or before this ISO-8601 timestamp
  --time-field FIELD     created or updated (default: updated)
  --out DIR              downloads root (default: $DL_ROOT/chatgpt,
                         or CHATGPT_ARCHIVE_DOWNLOADS)
  --include-archived     include the Archived section as well as active chats
  --no-media             do not download media referenced by conversations
  --max-media-size SIZE  largest media file to save (default 16MB; 0 disables).
                         SIZE is bytes or B/KB/MB/GB, e.g. 16MB or 500KB.
                         Oversized media stays in the records but is not written.
  --limit N              write at most N new records in this run
  --backend NAME         helium (default) or bctl
  --session NAME         bctl session to launch or attach to (default: chatgpt-archive,
                         or CHATGPT_ARCHIVE_SESSION)
  --cdp-url URL          attach to an existing CDP endpoint instead of launching
                         Helium (http://127.0.0.1:9222) or a bctl session
  --help, -h             show this help
  --version, -v          print the version

Browser and sign-in:
  The default backend attaches to Helium's debugging port on 127.0.0.1:9222.
  Start Helium with remote debugging enabled and sign in to chatgpt.com once
  in that browser. The run reuses an open https://chatgpt.com/* tab, or opens
  one if needed. Use --cdp-url to attach to another endpoint, or
  --backend bctl to use a dedicated session. ChatGPT traffic goes through
  that page; no cookies or access tokens are written to disk.

Timeframe:
  --since and --until are inclusive ISO-8601 timestamps compared against the
  field selected by --time-field (default: updated). A chat created before
  --since is still archived when its update time falls inside the range.
  The filter is applied to conversation metadata before full conversations
  are fetched.

Resume:
  Each account archives to DIR/chatgpt-<account-id>/: records.jsonl,
  media/, state.json and manifest.json. The records file is append-only: a
  rerun skips saved ids, appends missing ones and appends a new line for any
  chat updated since it was saved. state.json checkpoints the conversation
  lists, so a completed archive stops listing at the first page already
  covered by saved records. Use --limit for a timeboxed run and rerun to
  continue on any later day. manifest.json is rewritten at the end of every
  run from what was saved, including a stopped run.

  Press Ctrl-C once to stop after the current record or media file; saved
  data is kept and re-running resumes. Press it again to force exit. The
  interrupted run exits 130.

Media:
  Referenced images, files and other media are downloaded into the account's
  media/ folder and counted in manifest.json. Files already on disk are
  skipped; oversized files stay referenced in records.jsonl and are listed
  under media.oversized so a later run with a larger limit can fetch them.
  Downloads are best-effort: a missing library file, an expired link or a
  non-2xx body is reported as a failure without failing the archive. Use
  --no-media to skip media entirely. No cookies, tokens or headers are
  written to disk.
`;

const schema: ArgSchema = {
  values: ["since", "until", "time-field", "out", "max-media-size", "limit", "backend", "session", "cdp-url"],
  flags: ["include-archived", "no-media"],
  maxPositionals: 0,
};

function parseTimestamp(value: string, name: string): number {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) {
    throw new UsageError(`--${name} must be an ISO-8601 timestamp, got "${value}".\n\n${USAGE}`);
  }
  return ms;
}

function parseMaxMediaSize(value: string): number {
  try {
    return parseMediaSize(value);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new UsageError(`${detail}\n\n${USAGE}`);
  }
}

function parseLimit(value: string): number {
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit < 1) {
    throw new UsageError(`--limit must be a positive integer, got "${value}".\n\n${USAGE}`);
  }
  return limit;
}

export function parseArgs(argv: readonly string[]): Command {
  const [command, ...rest] = argv;
  if (!command || command === "--help" || command === "-h") return { kind: "help" };
  if (command === "--version" || command === "-v") return { kind: "version" };
  if (command === "dedup") {
    if (rest.includes("--help") || rest.includes("-h")) return { kind: "help" };
    const parsed = parseCliArgs(rest, { values: ["out"], flags: [], maxPositionals: 0 });
    return { kind: "dedup", outRoot: parsed.values.get("out") ?? (process.env["CHATGPT_ARCHIVE_DOWNLOADS"] || join(downloadRoot(), "chatgpt")) };
  }
  if (command !== "download") throw new UsageError(`Unknown command "${command}".\n\n${USAGE}`);
  if (rest.includes("--help") || rest.includes("-h")) return { kind: "help" };
  const parsed = parseCliArgs(rest, schema);
  const timeFieldValue = parsed.values.get("time-field") ?? "updated";
  if (timeFieldValue !== "created" && timeFieldValue !== "updated") {
    throw new UsageError(`--time-field must be "created" or "updated", got "${timeFieldValue}".\n\n${USAGE}`);
  }
  const since = parsed.values.get("since") ?? null;
  const until = parsed.values.get("until") ?? null;
  const limitValue = parsed.values.get("limit");
  return {
    kind: "download",
    options: {
      since,
      until,
      sinceMs: since === null ? null : parseTimestamp(since, "since"),
      untilMs: until === null ? null : parseTimestamp(until, "until"),
      timeField: timeFieldValue,
      outRoot: parsed.values.get("out") ?? (process.env["CHATGPT_ARCHIVE_DOWNLOADS"] || join(downloadRoot(), "chatgpt")),
      includeArchived: parsed.flags.has("include-archived"),
      noMedia: parsed.flags.has("no-media"),
      maxMediaBytes: parsed.values.has("max-media-size")
        ? parseMaxMediaSize(parsed.values.get("max-media-size")!)
        : DEFAULT_MAX_MEDIA_BYTES,
      limit: limitValue === undefined ? null : parseLimit(limitValue),
      backend: parsed.values.get("backend"),
      session: parsed.values.get("session"),
      cdpUrl: parsed.values.get("cdp-url"),
    },
  };
}
