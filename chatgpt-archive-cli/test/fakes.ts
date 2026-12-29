import type { MediaDownloadDeps } from "../src/media.ts";
import { mediaErrorBody } from "../../lib/media.ts";
import { join } from "node:path";
import { FakeTransport, makeDeps } from "../../chatgpt-archive-core/test/fakes.ts";
import { createChatgptArchive, decodeArchiveState, encodeArchiveState, emptyArchiveState, type ArchiveState, extractMediaJobs, type MediaJob } from "../../chatgpt-archive-core/src/index.ts";
import type {
  ArchivedRecord,
  ArchiveManifest,
  ChatgptArchive,
  ChatRef,
  MediaManifest,
  MediaFailure,
  Session,
  TimeField,
} from "../../chatgpt-archive-core/src/index.ts";
import type { ProgressReport, ProgressReporter } from "../../lib/progress.ts";
import type { ArchiveFs } from "../src/storage.ts";
import { sha256Hex, splitLines, type ReferenceFiles } from "./reference.ts";

const reference = createChatgptArchive(makeDeps(new FakeTransport()).deps);

export async function referenceLine({ chat, body }: { chat: ChatRef; body: string }): Promise<string> {
  return reference.encodeRecordLine(await reference.toArchivedRecord(chat, JSON.parse(body)));
}

const LEGACY_FOLDER = /^chatgpt-\d{4}-\d{2}-\d{2}$/;

export function archiveDir(outRoot: string, accountId: string): string {
  const safeId = accountId.replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 80);
  return join(outRoot, "chatgpt-" + safeId);
}

function scanRecordLines(content: string, archive: ChatgptArchive): { byId: Map<string, string>; undecodable: number } {
  const byId = new Map<string, string>();
  let undecodable = 0;
  for (const line of splitLines(content)) {
    const record = archive.decodeRecordLine(line);
    if (record === null) undecodable++;
    else byId.set(record.id, line);
  }
  return { byId, undecodable };
}

/** Keep a torn final line verbatim, but never append a record onto it. */
function recordAppender(fs: ReferenceFiles, path: string, existing: string): (line: string) => void {
  let needsSeparator = existing !== "" && !existing.endsWith("\n");
  return (line) => {
    fs.appendText(path, (needsSeparator ? "\n" : "") + line + "\n");
    needsSeparator = false;
  };
}

function importLegacyRecords(fs: ArchiveFs & FakeFs, outRoot: string, recordsPath: string, archive: ChatgptArchive): void {
  const existing = fs.readText(recordsPath) ?? "";
  const saved = scanRecordLines(existing, archive).byId;
  const append = recordAppender(fs, recordsPath, existing);
  for (const name of fs.listDirs(outRoot)) {
    if (!LEGACY_FOLDER.test(name)) continue;
    const legacy = scanRecordLines(fs.readText(join(outRoot, name, "records.jsonl")) ?? "", archive).byId;
    for (const [id, line] of legacy) {
      if (saved.has(id)) continue;
      append(line);
      saved.set(id, line);
    }
  }
}

function readArchiveState(
  fs: ArchiveFs & FakeFs,
  outRoot: string,
  outputDir: string,
  accountId: string,
  archive: ChatgptArchive,
): ArchiveState {
  const path = join(outputDir, "state.json");
  const raw = fs.readText(path);
  if (raw === null) {
    importLegacyRecords(fs, outRoot, join(outputDir, "records.jsonl"), archive);
    return emptyArchiveState(accountId);
  }
  const state = decodeArchiveState(raw);
  if (state === null || state.accountId !== accountId) {
    throw new Error("The archive state at " + path + " is unreadable or belongs to another account.");
  }
  return state;
}

export interface FakeFs extends ReferenceFiles {
  writeBytes(path: string, bytes: Uint8Array): void;
  listDirs(path: string): readonly string[];
  files: Map<string, string>;
  bytes: Map<string, Uint8Array>;
  renames: Array<readonly [string, string]>;
  dirs: Set<string>;
}

export function createMemoryFs(files: Record<string, string> = {}): ArchiveFs & FakeFs {
  const filesByName = new Map(Object.entries(files));
  const bytesByName = new Map<string, Uint8Array>();
  const renames: Array<readonly [string, string]> = [];
  const dirs = new Set<string>();
  return {
    files: filesByName,
    bytes: bytesByName,
    renames,
    dirs,
    prepare(root, accountId, expected = accountId) {
      if (expected !== accountId) throw new Error("The archive account changed.");
      const outputDir = archiveDir(root, accountId);
      this.mkdir(outputDir);
      return { outputDir, state: readArchiveState(this, root, outputDir, accountId, createFakeArchive()) };
    },
    async writeRecords(path, { chats, window, limit }, start, read) {
      const existing = this.readText(path) ?? "";
      const archive = createFakeArchive();
      const saved = scanRecordLines(existing, archive).byId;
      const seen = new Set<string>();
      const todo = [];
      for (const [index, chat] of chats.entries()) {
        if (!archive.withinTimeframe(chat, window.since, window.until, window.field)) continue;
        if (seen.has(chat.id)) continue;
        seen.add(chat.id);
        const line = saved.get(chat.id);
        const record = line === undefined ? null : archive.decodeRecordLine(line);
        if (record && record.updatedMs >= chat.updatedMs && record.title === chat.title) continue;
        todo.push({ index, refresh: line !== undefined });
      }
      const picks = limit === null ? todo : todo.slice(0, limit);
      const append = recordAppender(this, path, existing);
      start(picks.length);
      let written = 0;
      let refreshed = 0;
      for (const pick of picks) {
        const chat = chats[pick.index]!;
        const body = await read(chat, written, picks.length);
        if (body === null) break;
        append(await referenceLine({ chat, body }));
        if (pick.refresh) refreshed++;
        written++;
      }
      return {
        total: picks.length, written, refreshed,
        skipped: chats.filter(chat => saved.has(chat.id)).length,
      };
    },
    async publish(dir, prior, active, archived, stopped, details, onManifest) {
      const archive = createFakeArchive();
      const text = this.readText(join(dir, "records.jsonl")) ?? "";
      const { byId, undecodable } = scanRecordLines(text, archive);
      const archivedIds = new Set(archived.chats.map(chat => chat.id));
      const scopes = { ...prior.scopes };
      for (const scope of ["active", "archived"] as const) {
        const result = scope === "active" ? active : archived;
        const covered = result.chats.every(chat => {
          const saved = archive.decodeRecordLine(byId.get(chat.id) ?? "");
          return saved !== null && saved.updatedMs >= chat.updatedMs && saved.title === chat.title;
        });
        scopes[scope] = {
          complete: result.enumerated && covered && !stopped,
          scanned: prior.scopes[scope].scanned + result.pages,
        };
      }
      const total = byId.size;
      const archivedCount = [...byId.keys()].filter(id => archivedIds.has(id)).length;
      const manifest = reference.buildManifest({
        ...details, accountId: prior.accountId, total, archived: archivedCount, sha256OfRecords: await sha256Hex(text),
      });
      filesByName.set(join(dir, "manifest.json"), manifest);
      onManifest();
      filesByName.set(join(dir, "state.json"), encodeArchiveState({ ...prior, scopes }));
      const { media, timeField, since, until } = details;
      const timeframe = since === null && until === null
        ? `${timeField}: any time`
        : `${timeField}: ${since ?? "beginning"} .. ${until ?? "now"}`;
      const summary = { ...details.counts, timeframe, media, stopped, undecodable, outputDir: dir };
      const progress = `archived ${summary.written}, refreshed ${summary.refreshed}, skipped ${summary.skipped}, `
        + `media ${media.downloaded}/${media.failed}/${media.skipped}, output ${dir}`
        + (summary.undecodable > 0 ? `, ${summary.undecodable} undecodable record line(s) kept` : "")
        + (summary.stopped ? ", stopped" : "");
      return { total, archived: archivedCount, undecodable, timeframe, progress, message: formatSummary(summary) };
    },
    runMediaBatch: referenceMediaBatch,
    async mediaJobs(path, signal) {
      const jobs = new Map<string, MediaJob>();
      for await (const line of this.readLines(path)) {
        if (signal?.aborted) return [];
        let value: unknown;
        try { value = JSON.parse(line); } catch { continue; }
        if (!value || typeof value !== "object" || !("record" in value)) continue;
        for (const job of extractMediaJobs(value.record)) {
          if (!jobs.has(job.id)) jobs.set(job.id, job);
        }
      }
      return [...jobs.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    },
    mkdir(path) {
      dirs.add(path);
    },
    readText(path) {
      return filesByName.get(path) ?? null;
    },
    async *readLines(path) {
      const text = filesByName.get(path);
      if (text === undefined) return;
      for (const line of text.split("\n")) {
        if (line !== "") yield line;
      }
    },
    appendText(path, text) {
      filesByName.set(path, (filesByName.get(path) ?? "") + text);
    },
    writeText(path, text) {
      filesByName.set(path, text);
    },
    listDirs(path) {
      const prefix = path.endsWith("/") ? path : path + "/";
      return [...dirs]
        .filter((dir) => dir.startsWith(prefix) && !dir.slice(prefix.length).includes("/"))
        .map((dir) => dir.slice(prefix.length));
    },
    exists(path) {
      return filesByName.has(path) || bytesByName.has(path);
    },
    saveAttachment(dir, filename, bytes, limit) {
      const target = join(dir, filename);
      if (this.exists(target)) return "existing";
      if (bytes.length === 0) throw new Error("empty media response");
      const body = mediaErrorBody(bytes);
      if (body !== null) throw new Error("media response is an error: " + body);
      if (limit > 0 && bytes.length > limit) return "oversized";
      const part = target + ".part";
      try {
        this.writeBytes(part, bytes);
        this.rename(part, target);
        return "saved";
      } finally {
        this.remove(part);
      }
    },
    writeBytes(path, bytes) {
      bytesByName.set(path, bytes.slice());
      filesByName.delete(path);
    },
    rename(from, to) {
      if (bytesByName.has(to) || filesByName.has(to)) {
        throw new Error("Refusing to overwrite existing media file: " + to);
      }
      const data = bytesByName.get(from);
      if (data !== undefined) {
        bytesByName.delete(from);
        bytesByName.set(to, data);
      } else {
        const text = filesByName.get(from);
        if (text !== undefined) {
          filesByName.delete(from);
          filesByName.set(to, text);
        }
      }
      renames.push([from, to]);
    },
    replace(from, to) {
      const data = bytesByName.get(from);
      const text = filesByName.get(from);
      if (data === undefined && text === undefined) throw new Error("Missing file: " + from);
      bytesByName.delete(to);
      filesByName.delete(to);
      if (data !== undefined) {
        bytesByName.delete(from);
        bytesByName.set(to, data);
      } else if (text !== undefined) {
        filesByName.delete(from);
        filesByName.set(to, text);
      }
      renames.push([from, to]);
    },
    remove(path) {
      bytesByName.delete(path);
      filesByName.delete(path);
    },
  };
}

export function chat(id: string, title: string, createdMs: number, updatedMs = createdMs, archived = false): ChatRef {
  return { id, title, createdMs, updatedMs, archived };
}

export interface FakeArchiveOptions {
  readonly active?: readonly ChatRef[];
  readonly archived?: readonly ChatRef[];
  readonly pages?: Readonly<Partial<Record<"active" | "archived", readonly (readonly ChatRef[])[]>>>;
  readonly session?: Session;
  readonly records?: Readonly<Record<string, unknown>>;
  readonly media?: Readonly<Record<string, Uint8Array | Error>>;
  readonly mediaHandler?: (path: string) => Promise<Uint8Array>;
}

export function createFakeArchive(options: FakeArchiveOptions = {}): ChatgptArchive {
  const session: Session = options.session ?? { accountId: "account-1", accessToken: "token" };
  return {
    setToken() {},
    async session() {
      return session;
    },
    async list(scope, onPage) {
      const items = scope === "active" ? [...(options.active ?? [])] : [...(options.archived ?? [])];
      const pages = options.pages?.[scope] ?? (items.length === 0 ? [] : [items]);
      const delivered: ChatRef[] = [];
      let seen = 0;
      for (const page of pages) {
        seen += page.length;
        delivered.push(...page);
        if (onPage !== undefined && onPage([...page], seen) === true) break;
      }
      return delivered;
    },
    async record(id) {
      const custom = options.records?.[id];
      return custom === undefined ? { id } : custom;
    },
    withinTimeframe(value, sinceMs, untilMs, field: TimeField) {
      const time = field === "created" ? value.createdMs : value.updatedMs;
      if (sinceMs !== null && time < sinceMs) return false;
      if (untilMs !== null && time > untilMs) return false;
      return true;
    },
    async toArchivedRecord(value, record) {
      return {
        id: value.id,
        title: value.title,
        createdMs: value.createdMs,
        updatedMs: value.updatedMs,
        url: "https://chatgpt.com/c/" + value.id,
        recordSha256: "sha-" + value.id,
        record,
      } satisfies ArchivedRecord;
    },
    async getMediaBytes(path) {
      if (options.mediaHandler !== undefined) return options.mediaHandler(path);
      const value = options.media?.[path];
      if (value instanceof Error) throw value;
      if (value === undefined) throw new Error("No fake media for " + path);
      return value;
    },
    encodeRecordLine(record) {
      return JSON.stringify({ format: "chatgpt-archive-record", version: 1, ...record });
    },
    decodeRecordLine(line) {
      try {
        const value = JSON.parse(line) as { id?: unknown };
        return typeof value.id === "string" ? value as ArchivedRecord : null;
      } catch {
        return null;
      }
    },
    buildManifest(input) {
      const manifest = { format: "chatgpt-archive", version: 1, ...input } satisfies ArchiveManifest;
      return JSON.stringify(manifest, null, 2) + "\n";
    },
  };
}

export function lineFor(id: string, title: string, createdMs = 1, updatedMs = 1): string {
  const record: ArchivedRecord = {
    id,
    title,
    createdMs,
    updatedMs,
    url: "https://chatgpt.com/c/" + id,
    recordSha256: "sha-" + id,
    record: { id },
  };
  return JSON.stringify({ format: "chatgpt-archive-record", version: 1, ...record });
}

export function createReporter(): ProgressReporter & { reports: ProgressReport[] } {
  const reports: ProgressReport[] = [];
  return {
    reports,
    update(report) {
      reports.push(report);
    },
    finish() {},
  };
}

export function knownAccountIds(fs: ArchiveFs & FakeFs, outRoot: string): string[] {
  const ids = new Set<string>();
  for (const name of fs.listDirs(outRoot)) {
    if (LEGACY_FOLDER.test(name) || !name.startsWith("chatgpt-")) continue;
    const path = join(outRoot, name, "manifest.json");
    const raw = fs.readText(path);
    if (raw === null) continue;
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      throw new Error("The archive manifest at " + path + " is unreadable.");
    }
    if (value === null || typeof value !== "object") {
      throw new Error("The archive manifest at " + path + " is unreadable.");
    }
    const accountId = (value as Record<string, unknown>)["accountId"];
    if (typeof accountId === "string" && accountId !== "") ids.add(accountId);
  }
  return [...ids];
}

function formatSummary(summary: {
  written: number; refreshed: number; skipped: number; outputDir: string; timeframe: string;
  stopped: boolean; undecodable: number; media: MediaManifest;
}): string {
  const { downloaded, failed, skipped, oversized, errors } = summary.media;
  const shown = errors.slice(0, 2).map((failure) => `${failure.id} (${failure.error})`).join("; ");
  const failures = errors.length === 0
    ? ""
    : ` Failed media: ${shown}${errors.length > 2 ? ` and ${errors.length - 2} more` : ""}. See manifest.json for all failures.`;
  const capped = oversized.length === 0 ? "" : ` Oversized media: ${oversized.join(", ")}.`;
  const stopped = summary.stopped ? " Stopped early; rerun to resume." : "";
  const undecodable = summary.undecodable === 0 ? "" : ` ${summary.undecodable} undecodable record line(s) kept in records.jsonl.`;
  return `Archived ${summary.written} conversation(s), refreshed ${summary.refreshed}, skipped ${summary.skipped} already saved. `
    + `Media: ${downloaded} downloaded, ${failed} failed, ${skipped} skipped.${failures}${capped}`
    + ` Timeframe: ${summary.timeframe}. Output: ${summary.outputDir}${undecodable}${stopped}`;
}

async function referenceMediaBatch(mediaDir: string, deps: MediaDownloadDeps): Promise<MediaManifest> {
  const { fs, archive, reporter, jobs, maxMediaBytes, signal } = deps;
  const MAX_CONCURRENCY = 4;
  const describeError = (error: unknown) => error instanceof Error ? error.message : String(error);
  let cursor = 0;
  let done = 0;
  let downloaded = 0;
  let skipped = 0;
  let failed = 0;
  const errors: MediaFailure[] = [];
  const oversized: string[] = [];

  const worker = async (): Promise<void> => {
    for (;;) {
      if (signal?.aborted) return;
      const index = cursor++;
      if (index >= jobs.length) return;
      const job = jobs[index]!;
      const target = join(mediaDir, job.filename);
      if (fs.exists(target)) {
        skipped++;
      } else {
        try {
          const bytes = await archive.getMediaBytes(job.path);
          if (signal?.aborted) return;
          const outcome = fs.saveAttachment(mediaDir, job.filename, bytes, maxMediaBytes);
          if (outcome === "saved") downloaded++;
          else {
            if (outcome === "oversized") oversized.push(job.id);
            skipped++;
          }
        } catch (error) {
          if (signal?.aborted) return;
          if (fs.exists(target)) {
            skipped++;
          } else {
            failed++;
            errors.push({ id: job.id, error: describeError(error) });
          }
        }
      }
      done++;
      reporter.update({ phase: "media", done, total: jobs.length, note: job.filename });
    }
  };

  const workers = Array.from({ length: Math.min(MAX_CONCURRENCY, jobs.length) }, () => worker());
  await Promise.all(workers);
  const byId = (left: string, right: string): number => left < right ? -1 : left > right ? 1 : 0;
  errors.sort((left, right) => byId(left.id, right.id));
  oversized.sort(byId);
  return { downloaded, failed, skipped, errors, oversized };
}
