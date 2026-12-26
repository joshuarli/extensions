import { Effect } from "effect";
import { parseStatusTweetId } from "../../x-archive-core/src/status-url.ts";
import { postsFromConversation } from "../../x-archive-core/src/thread-posts.ts";
import { buildThreadOnefilePayload } from "../../x-archive-core/src/thread-onefile.ts";
import { fetchResourceBytes } from "../../onefile-core/src/fetch-resource.ts";
import { saveTab } from "../../onefile-core/src/workflow.ts";
import { createArchiveBlobUrl } from "../../extension-onefile/src/offscreen-download.ts";
import { loadConversation } from "./thread-conversation.ts";
import { notifyDownload } from "./notify.ts";
import {
  finishXThreadProgress,
  formatOnefileProgressTitle,
  startXThreadProgress,
  updateXThreadProgress,
} from "./thread-progress.ts";

export class XThreadArchiveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XThreadArchiveError";
  }
}

const inFlight = new Set<string>();
const saveTabInFlight = new Map<number, string>();

let cachedLoaderSource: Promise<string> | null = null;

function loadLoaderSource(): Promise<string> {
  if (!cachedLoaderSource) {
    cachedLoaderSource = globalThis.fetch(chrome.runtime.getURL("inject/onefile/loader.js")).then((response) => {
      if (!response.ok) throw new Error(`Loader bundle answered HTTP ${response.status}.`);
      return response.text();
    });
    cachedLoaderSource.catch(() => {
      cachedLoaderSource = null;
    });
  }
  return cachedLoaderSource;
}

type CaptureStatus = { readonly title: string; readonly badge: string; readonly badgeColor: string };

export async function saveXThread(
  tab: chrome.tabs.Tab,
  expectedId: string,
  setStatus: (tabId: number, state: CaptureStatus) => void,
): Promise<void> {
  const focalId = parseStatusTweetId(tab.url ?? "");
  if (!focalId || tab.id === undefined) throw new XThreadArchiveError("Open an X status page first.");
  const tabId = tab.id;
  if (focalId !== expectedId) throw new XThreadArchiveError("The active X post changed; reopen the popup.");
  if (inFlight.has(focalId)) throw new XThreadArchiveError("This thread is already being archived.");

  inFlight.add(focalId);
  const controller = new AbortController();
  const keepAlive = setInterval(() => {
    void chrome.runtime.getPlatformInfo().catch(() => undefined);
  }, 20_000);

  function report(state: CaptureStatus): void {
    updateXThreadProgress(tabId, state.title);
    void chrome.tabs.get(tabId).then((current) => {
      if (parseStatusTweetId(current.url ?? "") === focalId) setStatus(tabId, state);
    }).catch(() => undefined);
  }

  startXThreadProgress(tabId, focalId, "X thread: starting…");
  report({ title: "X thread: starting…", badge: "…", badgeColor: "#1d9bf0" });

  try {
    report({ title: "X thread: reading conversation…", badge: "1", badgeColor: "#1d9bf0" });
    const { page, missingReplies } = await loadConversation(tabId, focalId, controller.signal, () => {
      report({ title: "X thread: reloading the post to load replies…", badge: "↻", badgeColor: "#1d9bf0" });
    });
    if (missingReplies) console.warn("X thread is missing replies:", missingReplies);
    const observedAt = new Date().toISOString();
    const posts = postsFromConversation(page, focalId, observedAt);
    if (posts.length === 0) throw new XThreadArchiveError("X did not return any posts for this thread.");
    const sourceUrl = tab.url ?? `https://x.com/i/web/status/${focalId}`;
    const capturedAtMs = Date.now();
    const payload = buildThreadOnefilePayload(posts, sourceUrl, capturedAtMs, missingReplies !== null);
    const imageTotal = payload.resources.length;
    report({
      title: imageTotal > 0
        ? `X thread: found ${posts.length} posts, fetching ${imageTotal} image(s)…`
        : `X thread: found ${posts.length} posts, building archive…`,
      badge: "2",
      badgeColor: "#1d9bf0",
    });

    const outcome = await Effect.runPromise(
      saveTab(
        { id: tabId, url: sourceUrl, title: payload.title },
        {
          executeCapture: async () => payload,
          fetchResource: (url, pageUrl) => fetchResourceBytes(url, undefined, pageUrl),
          loadLoaderSource,
          downloadBlob: async (blob, filename) => {
            updateXThreadProgress(tabId, "X thread: saving download…");
            const archive = await createArchiveBlobUrl(
              await blob.arrayBuffer(),
              blob.type || "application/octet-stream",
            );
            try {
              return await chrome.downloads.download({
                url: archive.url,
                filename,
                saveAs: false,
                conflictAction: "uniquify",
              });
            } finally {
              archive.release();
            }
          },
          setActionState: async (activeTabId, title, badge) => {
            const friendly = formatOnefileProgressTitle(title);
            setStatus(activeTabId, {
              title: friendly,
              badge,
              badgeColor: badge === "!" ? "#c5221f" : "#1d9bf0",
            });
            updateXThreadProgress(activeTabId, friendly);
          },
          log: (...args) => {
            console.warn(...args);
          },
          nowMs: () => capturedAtMs,
          archiveKind: "portable",
        },
        saveTabInFlight,
      ),
    );

    const gaps = [
      ...(missingReplies ? ["some replies"] : []),
      ...(outcome.degraded ? [`${outcome.missingCount} image(s)`] : []),
    ].join(" and ");
    const statusTitle = gaps
      ? `X thread saved without ${gaps}: ${outcome.filename}`
      : `X thread saved: ${outcome.filename}`;
    finishXThreadProgress(tabId, statusTitle, { filename: outcome.filename });
    report({ title: statusTitle, badge: gaps ? "!" : "OK", badgeColor: gaps ? "#c5221f" : "#188038" });
    await notifyDownload(
      gaps ? "X thread saved with gaps" : "X thread download started",
      gaps
        ? `${outcome.filename} is missing ${gaps}. Check Downloads.`
        : `${outcome.filename} should appear in your Downloads folder.`,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const statusTitle = `X thread archive failed: ${message.slice(0, 200)}`;
    finishXThreadProgress(tabId, statusTitle, { error: message });
    report({ title: statusTitle, badge: "!", badgeColor: "#c5221f" });
    await notifyDownload("X thread archive failed", message.slice(0, 240));
    throw error;
  } finally {
    clearInterval(keepAlive);
    controller.abort();
    inFlight.delete(focalId);
  }
}