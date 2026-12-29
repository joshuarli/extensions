import { join } from "node:path";
import type {
  ChatgptArchive,
  MediaManifest,
  Session,
} from "../../chatgpt-archive-core/src/index.ts";
import { writeArchiveState } from "./state.ts";
import type { ProgressReporter } from "../../lib/progress.ts";
import type { DownloadOptions } from "./args.ts";
import { downloadMediaJobs } from "./media.ts";
import type { ArchiveFs, Listing } from "./storage.ts";

export interface RunInput {
  readonly options: DownloadOptions;
  readonly expectedAccountId?: string;
}

export interface RunDeps {
  readonly archive: ChatgptArchive;
  readonly fs: ArchiveFs;
  readonly reporter: ProgressReporter;
  readonly now: () => number;
  readonly signal?: AbortSignal;
}

export interface DownloadSummary {
  readonly written: number;
  readonly refreshed: number;
  readonly skipped: number;
  readonly total: number;
  readonly undecodable: number;
  readonly archived: number;
  readonly timeframe: string;
  readonly outputDir: string;
  readonly recordsPath: string;
  readonly manifestPath: string;
  readonly media: MediaManifest;
  readonly stopped: boolean;
}

function timeframeText(input: RunInput): string {
  const { since, until, timeField } = input.options;
  if (since === null && until === null) return `${timeField}: any time`;
  return `${timeField}: ${since ?? "beginning"} .. ${until ?? "now"}`;
}

async function readSession(archive: ChatgptArchive): Promise<Session> {
  try {
    return await archive.session();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Not signed in to ChatGPT in the attached browser. Sign in at https://chatgpt.com/ in that browser, then rerun. (${detail})`);
  }
}

export async function runDownload(input: RunInput, deps: RunDeps): Promise<DownloadSummary> {
  const { options } = input;
  const { archive, fs, reporter, signal } = deps;
  if (signal?.aborted) throw new DOMException("Stopped", "AbortError");
  const session = await readSession(archive);
  reporter.update({ phase: "session", done: 1, total: 1, note: `account ${session.accountId}` });

  const prepared = fs.prepare(options.outRoot, session.accountId, input.expectedAccountId);
  const { outputDir } = prepared;
  const recordsPath = join(outputDir, "records.jsonl");
  const manifestPath = join(outputDir, "manifest.json");
  let stopped = false;

  async function listScope(scope: "active" | "archived"): Promise<Listing> {
    let pages = 0;
    let listed = 0;
    let aborted = false;
    const chats = await archive.list(scope, (page, total) => {
      pages++;
      listed += page.length;
      reporter.update({
        phase: "list " + scope,
        done: listed,
        total,
        note: page.at(-1)?.title,
      });
      aborted = signal?.aborted === true;
      return aborted;
    });
    return { chats, pages, enumerated: !aborted };
  }

  let active: Listing = { chats: [], pages: 0, enumerated: false };
  let archived: Listing = { chats: [], pages: 0, enumerated: false };
  try {
    active = await listScope("active");
    if (options.includeArchived) archived = await listScope("archived");
    else reporter.update({ phase: "list archived", done: 0, total: 0, note: "disabled" });
  } catch (error) {
    if (signal === undefined || !signal.aborted) throw error;
    stopped = true;
  }

  const chats = [...active.chats, ...archived.chats];
  const { todo, skipped } = fs.select(recordsPath, chats, {
    field: options.timeField, since: options.sinceMs, until: options.untilMs,
  }, options.limit);

  let written = 0;
  let refreshed = 0;
  reporter.update({ phase: "records", done: 0, total: todo.length });
  async function* records() {
    for (let index = 0; index < todo.length; index++) {
      if (signal?.aborted) {
        stopped = true;
        break;
      }
      const pick = todo[index]!;
      const chat = chats[pick.index]!;
      reporter.update({ phase: "records", done: index, total: todo.length, note: chat.title });
      let line: string;
      try {
        const record = await archive.record(chat.id);
        const archivedRecord = await archive.toArchivedRecord(chat, record);
        line = archive.encodeRecordLine(archivedRecord);
      } catch (error) {
        if (!signal?.aborted) throw error;
        stopped = true;
        break;
      }
      yield line;
      if (pick.refresh) refreshed++;
      written++;
    }
  }
  if (todo.length > 0) await fs.appendRecords(recordsPath, records());
  reporter.update({ phase: "records", done: written, total: todo.length });

  let media: MediaManifest = { downloaded: 0, failed: 0, skipped: 0, errors: [], oversized: [] };
  if (options.noMedia) {
    reporter.update({ phase: "media", done: 0, total: 0, note: "disabled" });
  } else if (stopped) {
    reporter.update({ phase: "media", done: 0, total: 0, note: "stopped" });
  } else {
    media = await downloadMediaJobs({
      fs,
      archive,
      reporter,
      outputDir,
      jobs: await fs.mediaJobs(recordsPath, signal),
      maxMediaBytes: options.maxMediaBytes,
      ...(signal === undefined ? {} : { signal }),
    });
  }
  if (signal?.aborted) stopped = true;

  const { total, archived: archivedCount, undecodable, sha256OfRecords, next } =
    await fs.summarize(outputDir, prepared.state, active, archived, stopped);
  const manifest = archive.buildManifest({
    accountId: session.accountId,
    createdAt: new Date(deps.now()).toISOString(),
    since: options.since,
    until: options.until,
    timeField: options.timeField,
    total,
    archived: archivedCount,
    sha256OfRecords,
    media,
  });
  fs.writeAtomicText(manifestPath, manifest);
  reporter.update({ phase: "manifest", done: 1, total: 1 });

  writeArchiveState(fs, outputDir, next);

  const summary: DownloadSummary = {
    written,
    refreshed,
    skipped,
    total,
    undecodable,
    archived: archivedCount,
    timeframe: timeframeText(input),
    outputDir,
    recordsPath,
    manifestPath,
    media,
    stopped,
  };
  reporter.finish(
    `archived ${summary.written}, refreshed ${summary.refreshed}, skipped ${summary.skipped}, `
    + `media ${media.downloaded}/${media.failed}/${media.skipped}, output ${outputDir}`
    + (summary.undecodable > 0 ? `, ${summary.undecodable} undecodable record line(s) kept` : "")
    + (summary.stopped ? ", stopped" : ""),
  );
  return summary;
}

export function formatSummary(summary: DownloadSummary): string {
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
