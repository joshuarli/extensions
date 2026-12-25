import { fetchResourceBytes } from "../../onefile-core/src/fetch-resource.ts";
import { createArchiveBlobUrl } from "../../extension-onefile/src/offscreen-download.ts";
import { collectProfile, type ProfileStore } from "../../x-archive-core/src/collector.ts";
import type { RawBookmark } from "../../x-archive-core/src/parser.ts";
import { pictureUrl, profilePageHtml, type ReadImage } from "../../x-archive-core/src/profile-html.ts";
import type { ProfileScanState } from "../../x-archive-core/src/storage.ts";
import { forgetCapturedOperation } from "./background.ts";
import {
  PROFILE_POST_OPERATIONS,
  PROFILE_REPLY_OPERATIONS,
  currentUserId,
  parseProfileScreenName,
  readCredentials,
  type Operation,
  type ProfileTarget,
} from "./capture.ts";
import { readXSession } from "./thread-conversation.ts";
import type { XThreadProgressSnapshot } from "./thread-progress.ts";
import { notifyDownload } from "./notify.ts";

const CAPTURE_TIMEOUT_MS = 45_000;
const POLL_INTERVAL_MS = 400;
const NEEDED_OPERATIONS: readonly (readonly Operation[])[] = [
  ["UserByScreenName"], PROFILE_POST_OPERATIONS, PROFILE_REPLY_OPERATIONS,
];

type Status = { readonly title: string; readonly badge: string; readonly badgeColor: string };

interface ProfileRun {
  readonly controller: AbortController;
  progress: XThreadProgressSnapshot;
}

const runs = new Map<string, ProfileRun>();

export function readXProfileProgress(screenName: string): XThreadProgressSnapshot {
  return runs.get(screenName.toLowerCase())?.progress ?? { active: false, title: "" };
}

export function stopXProfile(screenName: string): void {
  runs.get(screenName.toLowerCase())?.controller.abort();
}

async function captureRequests(userId: string, screenName: string, signal: AbortSignal): Promise<void> {
  for (const operation of new Set(NEEDED_OPERATIONS.flat())) await forgetCapturedOperation(userId, operation);
  const profileUrl = `https://x.com/${screenName}`;
  const tabs = await Promise.all([profileUrl, `${profileUrl}/with_replies`]
    .map((url) => chrome.tabs.create({ url, active: false })));
  try {
    const deadline = Date.now() + CAPTURE_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (signal.aborted) throw new Error("Stopped before X returned any posts.");
      const { authorization, queryIds } = await readCredentials(userId);
      if (authorization && NEEDED_OPERATIONS.every((names) => names.some((name) => queryIds[name]))) return;
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
  } finally {
    await Promise.allSettled(tabs.flatMap((tab) => tab.id === undefined ? [] : [chrome.tabs.remove(tab.id)]));
  }
  throw new Error("X did not load this profile's posts and replies. Check that both tabs open, then try again.");
}

function memoryStore() {
  const posts = new Map<string, RawBookmark>();
  let state: ProfileScanState | null = null;
  const store: ProfileStore = {
    savePage: async (items) => {
      for (const item of items) posts.set(item.tweet_id, item);
    },
    loadState: async () => state,
    saveState: async (_targetUserId, next) => {
      state = next;
    },
  };
  return { posts, store, readState: () => state };
}

async function downloadPage(page: AsyncIterable<string>, filename: string): Promise<void> {
  const parts: Blob[] = [];
  for await (const chunk of page) parts.push(new Blob([chunk]));
  const type = "text/html";
  const archive = await createArchiveBlobUrl(await new Blob(parts, { type }).arrayBuffer(), type);
  try {
    await chrome.downloads.download({ url: archive.url, filename, saveAs: false, conflictAction: "uniquify" });
  } finally {
    archive.release();
  }
}

async function archiveProfile(
  screenName: string,
  signal: AbortSignal,
  report: (title: string) => void,
): Promise<{ filename: string; gaps: string }> {
  const userId = await currentUserId();
  if (!userId) throw new Error("Sign in to X in this browser first.");
  report(`Opening @${screenName} in the background…`);
  await captureRequests(userId, screenName, signal);

  const { posts, store, readState } = memoryStore();
  let target: ProfileTarget | null = null;
  let failure: unknown = null;
  try {
    await collectProfile({
      userId,
      store,
      signal,
      deps: {
        credentials: readCredentials,
        currentUserId,
        session: readXSession,
        readProfileTarget: async () => target,
        writeProfileTarget: async (_userId, next) => {
          target = next;
        },
      },
      report: (message) => {
        if (message.startsWith("X request paused")) report(`${posts.size} posts so far. ${message}`);
      },
      onProgress: () => report(`Reading @${screenName}: ${posts.size} posts so far…`),
    }, { screenName });
  } catch (error) {
    if (posts.size === 0) throw error;
    failure = error;
  }
  const profile = readState()?.profile;
  if (!profile || posts.size === 0) throw new Error(`X returned no posts for @${screenName}.`);

  let pictures = 0, missingPictures = 0;
  const readImage: ReadImage = async (url) => {
    const picture = signal.aborted ? null : await fetchResourceBytes(pictureUrl(url)).catch(() => null);
    if (picture) report(`${posts.size} posts read. Saving pictures: ${++pictures}…`);
    else missingPictures += 1;
    return picture;
  };
  const capturedAtIso = new Date().toISOString();
  const filename = `X profile @${screenName} ${capturedAtIso.slice(0, 10)}.html`;
  await downloadPage(profilePageHtml({
    profile: { ...profile, screen_name: profile.screen_name ?? screenName },
    posts: [...posts.values()],
    context: [],
    capturedAtIso,
    stoppedEarly: failure !== null,
  }, readImage), filename);
  const cause = signal.aborted ? "stopped early" : failure instanceof Error ? failure.message : "";
  const gaps = [cause, missingPictures > 0 ? `${missingPictures} pictures missing` : ""].filter(Boolean).join("; ");
  return { filename, gaps };
}

export async function saveXProfile(
  tabId: number,
  requestedName: string,
  setStatus: (tabId: number, status: Status) => void,
): Promise<void> {
  const screenName = parseProfileScreenName(`https://x.com/${requestedName}`);
  if (!screenName) throw new Error("Open an X profile first.");
  const key = screenName.toLowerCase();
  if (runs.get(key)?.progress.active) throw new Error("This profile is already being downloaded.");
  const run: ProfileRun = { controller: new AbortController(), progress: { active: true, title: "Starting…" } };
  runs.set(key, run);
  const keepAlive = setInterval(() => {
    void chrome.runtime.getPlatformInfo().catch(() => undefined);
  }, 20_000);

  function show(progress: XThreadProgressSnapshot, badge: string, badgeColor: string): void {
    run.progress = progress;
    void chrome.tabs.get(tabId).then((tab) => {
      if (parseProfileScreenName(tab.url ?? "")?.toLowerCase() === key) {
        setStatus(tabId, { title: progress.title, badge, badgeColor });
      }
    }).catch(() => undefined);
  }

  try {
    const { filename, gaps } = await archiveProfile(screenName, run.controller.signal, (title) => {
      show({ active: true, title }, "…", "#1d9bf0");
    });
    const title = gaps ? `Saved with gaps (${gaps}): ${filename}` : `Saved: ${filename}`;
    show({ active: false, title, filename }, gaps ? "!" : "OK", gaps ? "#c5221f" : "#188038");
    await notifyDownload(gaps ? "X profile saved with gaps" : "X profile saved", title);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    show({ active: false, title: `X profile download failed: ${message}`, error: message }, "!", "#c5221f");
    await notifyDownload("X profile download failed", message.slice(0, 240));
    throw error;
  } finally {
    clearInterval(keepAlive);
  }
}
