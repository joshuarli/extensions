import { existsSync, mkdirSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import {
  collect,
  collectLikes,
} from "../../x-archive-core/src/collector.ts";
import {
  assembleBookmarkArchive,
  assembleLikesArchive,
} from "../../x-archive-core/src/storage.ts";
import { buildMediaManifest, collectMediaJobs } from "../../x-archive-core/src/media.ts";
import {
  bookmarksFolderName,
  likesFolderName,
} from "../../x-archive-core/src/export-paths.ts";
import { buildDebugReport } from "../../x-archive-core/src/debug.ts";
import { RequestFailure } from "../../x-archive-core/src/api.ts";
import { renderArchive } from "../../x-archive-core/src/render.ts";
import type { Credentials } from "../../x-archive-core/src/capture.ts";
import { FsBookmarksStore, FsLikesStore } from "./fs-store.ts";
import type { Backend } from "./backend.ts";
import {
  buildDeps,
  readCapturedCredentials,
  readBrowserSession,
  type XSession,
} from "./deps.ts";
import { downloadPostsMedia, filterCompletedMedia, formatSize } from "./media.ts";
import { downloadSocialLists, ownScreenName } from "./social.ts";
import { writeJsonFile } from "./state.ts";
import { seedFromHelium } from "./seed.ts";
import { createProgressReporter, type ProgressReporter } from "../../lib/progress.ts";

const EXTENSION_VERSION = "x-archive-cli 0.1.0";
const SAFETY_TIMEOUT_MS = 6 * 60 * 60 * 1000;

export interface RunOptions {
  action: "download" | "collect" | "export";
  outRoot: string;
  render: boolean;
  backend: Backend;
  cdpUrl: string;
  maxMediaBytes: number;
  signal: AbortSignal;
}

function runSignal(options: RunOptions): AbortSignal {
  return AbortSignal.any([options.signal, AbortSignal.timeout(SAFETY_TIMEOUT_MS)]);
}

function wasStopped(error: unknown): boolean {
  return error instanceof RequestFailure && error.kind === "stopped";
}

export interface RunSummary {
  folder: string;
  jsonFile: string;
  posts: number;
  mediaTotal: number;
  mediaDownloaded: number;
  mediaFailed: number;
  mediaSkipped: number;
  archiveHtml: string | null;
  failures: string[];
  collectionReason: string;
}

class StatusLog {
  private readonly entries: Array<{ text: string; at: string }> = [];
  readonly progress: ProgressReporter;
  constructor(progress: ProgressReporter) {
    this.progress = progress;
  }
  add(text: string): void {
    this.entries.push({ text, at: new Date().toISOString() });
    if (this.entries.length > 40) this.entries.shift();
  }
  say(phase: string, text: string): void {
    this.add(text);
    this.progress.update({ phase, done: 0, total: null, note: text });
  }
  report(text: string): void {
    this.add(text);
    if (text.startsWith("X request paused after ") || text.includes("restarting the scan")) process.stderr.write(text + "\n");
  }
  list(): Array<{ text: string; at: string }> {
    return [...this.entries];
  }
}

export function progressLogger(progress: ProgressReporter, label: string): ({ posts, pages }: { posts: number; pages: number }) => void {
  return ({ posts, pages }) => {
    progress.update({ phase: label, done: posts, total: null, note: pages + (pages === 1 ? " page" : " pages") });
  };
}

interface FinishExportInput {
  session: XSession;
  credentials: Credentials;
  options: RunOptions;
  status: StatusLog;
  outDir: string;
  folder: string;
  jsonFile: string;
  archive: Record<string, unknown>;
  posts: unknown[];
  mediaFailedInArchive: number;
  debugTool: string;
  archiveMeta: unknown;
  collectionReason: string;
}

async function finishExport(input: FinishExportInput): Promise<RunSummary> {
  const { session, credentials, options, status, outDir, folder, jsonFile, archive, posts, mediaFailedInArchive, debugTool, archiveMeta, collectionReason } = input;
  mkdirSync(outDir, { recursive: true });
  const jobsAll = collectMediaJobs(posts);
  const missingFromArchive = jobsAll.missing + mediaFailedInArchive;
  const jobs = filterCompletedMedia(jobsAll.jobs, outDir);
  const limitText = formatSize(options.maxMediaBytes);
  status.say("media", "Media: " + jobsAll.jobs.length + " items (" + missingFromArchive + " missing or unavailable); fetching " + jobs.length
    + (options.maxMediaBytes > 0 ? ". Skipping files over " + limitText + "." : ". No size limit."));
  const media = await downloadPostsMedia(jobs, {
    folder: outDir,
    maxBytes: options.maxMediaBytes,
    signal: options.signal,
    onProgress: ({ downloaded, failed, skipped, total }) => {
      const done = downloaded + failed + skipped;
      if (done % 25 === 0 || done === total) {
        status.progress.update({ phase: "media", done, total, note: downloaded + " downloaded"
          + (failed ? " · " + failed + " failed" : "")
          + (skipped ? " · " + skipped + " skipped" : "") });
      }
    },
  });
  if (media.skipped.length > 0) {
    status.add("Skipped " + media.skipped.length + " media file(s) over " + limitText + "; nothing was written to disk for them.");
  }
  if (media.stopped) {
    status.add("Media download stopped; saved media files are kept.");
  }
  const mediaDownloaded = jobsAll.jobs.length - jobs.length + media.downloaded;
  // The archive is still in memory: augment and rewrite it directly instead
  // of re-reading, parsing, and re-serializing the whole export.
  const exportData: Record<string, unknown> = { ...archive, media_manifest: buildMediaManifest(jobsAll.jobs, media) };
  writeJsonFile(join(outDir, jsonFile), exportData, 0o644);
  const failures: string[] = [];
  const report = buildDebugReport(
    {
      accountId: session.userId,
      requestedProfile: undefined,
      exportFolder: folder,
      extensionVersion: EXTENSION_VERSION,
      archive: archiveMeta,
      media,
      reportName: debugTool,
      statusLog: status.list(),
      failures,
    },
    {
      credentials,
      storedTarget: null,
      lastCapture: null,
      unmatchedOps: [],
      lastError: null,
      statusLog: status.list(),
    },
  );
  writeJsonFile(join(outDir, "debug.json"), report, 0o644);
  let archiveHtml: string | null = null;
  if (options.render) {
    status.say("rendering", "Rendering archive.html…");
    try {
      const rendered = await renderArchive({ folder: outDir });
      archiveHtml = rendered.output;
      status.say("rendering", "Rendered archive.html (" + rendered.posts + " posts).");
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      failures.push("Rendering failed: " + detail);
      status.add("Rendering failed: " + detail + "; the JSON archive is still complete.");
      writeJsonFile(join(outDir, "debug.json"), { ...report, failures }, 0o644);
    }
  }
  return {
    folder,
    jsonFile,
    posts: posts.length,
    mediaTotal: jobsAll.jobs.length,
    mediaDownloaded,
    mediaFailed: media.failed.length + missingFromArchive,
    mediaSkipped: media.skipped.length,
    archiveHtml,
    failures,
    collectionReason,
  };
}

async function downloadBookmarks(session: XSession, credentials: Credentials, options: RunOptions, status: StatusLog, accountHandle: string): Promise<RunSummary> {
  const store = new FsBookmarksStore(session.userId);
  const deps = buildDeps(session, credentials);
  if (options.action !== "export") {
    status.say("collecting", "Scanning bookmarks (existing saved posts are retained)…");
    try {
      await collect({
        userId: session.userId,
        store,
        deps,
        signal: runSignal(options),
        report: (text) => status.report(text),
        onProgress: progressLogger(status.progress, "bookmarks"),
      });
    } catch (error) {
      if (!wasStopped(error)) throw error;
      status.say("stopping", "Stopped; exporting what was saved.");
    }
    if (options.action === "collect") {
      const state = await store.loadState();
      return { folder: "-", jsonFile: "-", posts: (await store.allRecords()).length,
        mediaTotal: 0, mediaDownloaded: 0, mediaFailed: 0, mediaSkipped: 0, archiveHtml: null, failures: [],
        collectionReason: state?.reason ?? "unknown" };
    }
  }
  const state = await store.loadState();
  const raw = await store.allRecords();
  if (options.action === "export" && raw.length === 0) {
    throw new Error("The local bookmarks archive is empty. Run `x download self` without --export-only.");
  }
  status.say("export", "Assembling bookmarks.json…");
  const archive = assembleBookmarkArchive(raw, await store.allFolders(), state, session.userId);
  const folder = join(accountHandle, bookmarksFolderName());
  const outDir = join(options.outRoot, folder);
  mkdirSync(outDir, { recursive: true });
  writeJsonFile(join(outDir, "bookmarks.json"), archive, 0o644);
  return finishExport({
    session, credentials, options, status, outDir, folder,
    jsonFile: "bookmarks.json",
    archive: archive as unknown as Record<string, unknown>,
    posts: archive.bookmarks,
    mediaFailedInArchive: 0,
    debugTool: "x-bookmarks-debug",
    archiveMeta: archive.export_metadata,
    collectionReason: (archive.export_metadata as Record<string, unknown>)["collection"]
      ? String(((archive.export_metadata as Record<string, unknown>)["collection"] as Record<string, unknown>)["reason"])
      : "unknown",
  });
}

async function downloadLikes(session: XSession, credentials: Credentials, options: RunOptions, status: StatusLog, accountHandle: string): Promise<RunSummary> {
  const store = new FsLikesStore(session.userId);
  const deps = buildDeps(session, credentials);
  if (options.action !== "export") {
    status.say("collecting", "Scanning likes (existing saved posts are retained)…");
    try {
      await collectLikes({
        userId: session.userId,
        store,
        deps,
        signal: runSignal(options),
        report: (text) => status.report(text),
        onProgress: progressLogger(status.progress, "likes"),
      });
    } catch (error) {
      if (!wasStopped(error)) throw error;
      status.say("stopping", "Stopped; exporting what was saved.");
    }
    if (options.action === "collect") {
      const state = await store.loadState();
      return { folder: "-", jsonFile: "-", posts: (await store.allRecords()).length,
        mediaTotal: 0, mediaDownloaded: 0, mediaFailed: 0, mediaSkipped: 0, archiveHtml: null, failures: [],
        collectionReason: state?.reason ?? "unknown" };
    }
  }
  const state = await store.loadState();
  const raw = await store.allRecords();
  if (options.action === "export" && raw.length === 0) {
    throw new Error("The local likes archive is empty. Run `x download self` without --export-only.");
  }
  status.say("export", "Assembling likes.json…");
  const archive = assembleLikesArchive(raw, state, session.userId);
  const folder = join(accountHandle, likesFolderName());
  const outDir = join(options.outRoot, folder);
  mkdirSync(outDir, { recursive: true });
  writeJsonFile(join(outDir, "likes.json"), archive, 0o644);
  return finishExport({
    session, credentials, options, status, outDir, folder,
    jsonFile: "likes.json",
    archive: archive as unknown as Record<string, unknown>,
    posts: archive.likes,
    mediaFailedInArchive: 0,
    debugTool: "x-likes-debug",
    archiveMeta: archive.export_metadata,
    collectionReason: String(((archive.export_metadata as Record<string, unknown>)["collection"] as Record<string, unknown> | undefined)?.["reason"] ?? "unknown"),
  });
}

const SELF_FOLDER_PREFIXES = ["bookmarks-", "likes-", "social-"] as const;

function migrateFlatSelfFolders(outRoot: string, screenName: string): number {
  if (!existsSync(outRoot)) return 0;
  const moves: Array<{ source: string; destination: string; name: string }> = [];
  for (const entry of readdirSync(outRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const prefix = SELF_FOLDER_PREFIXES.find((candidate) => entry.name.startsWith(candidate));
    if (!prefix || !/^\d{4}-\d{2}-\d{2}$/u.test(entry.name.slice(prefix.length))) continue;
    moves.push({
      source: join(outRoot, entry.name),
      destination: join(outRoot, screenName, entry.name),
      name: entry.name,
    });
  }
  for (const move of moves) {
    if (existsSync(move.destination)) {
      throw new Error("Cannot move " + move.name + " under @" + screenName + ": " + move.destination + " already exists.");
    }
  }
  if (moves.length === 0) return 0;
  mkdirSync(join(outRoot, screenName), { recursive: true });
  for (const move of moves) renameSync(move.source, move.destination);
  return moves.length;
}

export async function downloadSelf(options: RunOptions): Promise<RunSummary[]> {
  const progress = createProgressReporter();
  const status = new StatusLog(progress);
  status.say("session", "Connecting to " + options.cdpUrl + "…");
  const session = await readBrowserSession(options.cdpUrl, options.backend);
  status.say("session", "Reading captured X credentials…");
  const credentials = await readCapturedCredentials(session, options.cdpUrl, options.backend, {
    required: [["Bookmarks"], ["Likes"]],
    onStatus: (text) => status.say("session", text),
    signal: options.signal,
  });
  status.say("session", "Resolving your X handle for self archives…");
  const accountHandle = await ownScreenName(options.cdpUrl, session.userId, options.signal);
  const moved = migrateFlatSelfFolders(options.outRoot, accountHandle);
  if (moved > 0) status.say("session", "Moved " + moved + " existing self archive folder(s) under @" + accountHandle + "/.");
  status.say("session", "Checking legacy extension archives…");
  const selfFailures: string[] = [];
  if (options.backend.kind === "bctl") {
    status.say("session", "Seeding needs the Helium extension, which the bctl appliance does not have; continuing with the local store.");
  } else {
    try {
      const seed = await seedFromHelium(session, options.cdpUrl);
      status.say("session", "Seeded from Helium: bookmarks " + seed.bookmarks.records + " posts"
        + (seed.bookmarks.already ? " (already up to date)" : ` (${seed.bookmarks.added ?? 0} added, ${seed.bookmarks.updated ?? 0} updated)`)
        + ", likes " + seed.likes.records + " posts"
        + (seed.likes.already ? " (already up to date)" : ` (${seed.likes.added ?? 0} added, ${seed.likes.updated ?? 0} updated)`)
        + ".");
    } catch (error) {
      if (!options.signal.aborted) selfFailures.push("Helium seeding unavailable: " + (error instanceof Error ? error.message : String(error)));
      status.say("session", "Helium seeding unavailable: " + (error instanceof Error ? error.message : String(error)) + ". Continuing with the local store.");
    }
  }
  const summaries: RunSummary[] = [];
  if (credentials.queryIds["Bookmarks"] && !options.signal.aborted) {
    summaries.push(await downloadBookmarks(session, credentials, options, status, accountHandle));
  } else if (!options.signal.aborted) {
    status.say("collecting", "Skipping bookmarks: never captured (open https://x.com/i/history in Helium once).");
  }
  if (credentials.queryIds["Likes"] && !options.signal.aborted) {
    summaries.push(await downloadLikes(session, credentials, options, status, accountHandle));
  } else if (!options.signal.aborted) {
    status.say("collecting", "Skipping likes: never captured (open https://x.com/i/history/likes in Helium once).");
  }
  if (!options.signal.aborted) {
    try {
      const social = await downloadSocialLists(session, {
        cdpUrl: options.cdpUrl,
        outRoot: options.outRoot,
        signal: options.signal,
        backend: options.backend,
        screenName: accountHandle,
        onStatus: (text) => status.say("session", text),
      });
      status.say("social", "Saved " + social.following + " following and " + social.followers
        + " followers to " + social.folder + "/ (" + social.reason + ").");
    } catch (error) {
      if (!options.signal.aborted) selfFailures.push("Following/followers capture failed: " + (error instanceof Error ? error.message : String(error)));
      status.say("social", "Following/followers capture failed: "
        + (error instanceof Error ? error.message : String(error)));
    }
  }
  progress.finish();
  for (const summary of summaries) summary.failures.push(...selfFailures);
  if (summaries.length === 0 && !options.signal.aborted) {
    throw new Error("Nothing captured yet. Open https://x.com/i/history and https://x.com/i/history/likes in Helium once, then retry.");
  }
  return summaries;
}

export function printSummary(label: string, summary: RunSummary): void {
  const html = summary.archiveHtml ? " · archive.html" : "";
  process.stderr.write(
    label + " → " + summary.folder + "/" + summary.jsonFile
    + " · " + summary.posts + " posts"
    + " · media " + summary.mediaDownloaded + "/" + summary.mediaTotal + " downloaded"
    + (summary.mediaFailed ? " (" + summary.mediaFailed + " unavailable)" : "")
    + (summary.mediaSkipped ? " (" + summary.mediaSkipped + " skipped: too large)" : "")
    + (summary.failures.length ? " · " + summary.failures.length + " failure(s)" : "")
    + " · collection: " + summary.collectionReason
    + html + "\n",
  );
}
