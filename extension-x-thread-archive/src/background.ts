import { Effect } from "effect";
import { graphqlRequest, RequestFailure } from "../../x-archive-core/src/api.ts";
import { currentUserId, readCredentials } from "../../extension-x-archive/src/capture.ts";
import { parseStatusTweetId } from "../../x-archive-core/src/status-url.ts";
import {
  conversationFromGraphql,
  conversationFromHtml,
  postsFromConversation,
} from "../../x-archive-core/src/thread-posts.ts";
import { buildThreadOnefilePayload } from "../../x-archive-core/src/thread-onefile.ts";
import { fetchResourceBytes } from "../../onefile-core/src/fetch-resource.ts";
import { saveTab } from "../../onefile-core/src/workflow.ts";
import { createArchiveBlobUrl } from "../../extension-onefile/src/offscreen-download.ts";
import { fetchConversationViaPageReload } from "./conversation-page.ts";
import { notifyXThreadArchive } from "./notify.ts";
import {
  finishXThreadProgress,
  formatOnefileProgressTitle,
  startXThreadProgress,
  updateXThreadProgress,
} from "./progress.ts";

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

const TWEET_DETAIL_VARIABLES = {
  focalTweetId: "",
  with_rux_injections: false,
  rankingMode: "Relevance",
  includePromotedContent: true,
  withCommunity: true,
  withQuickPromoteEligibilityTweetFields: true,
  withBirdwatchNotes: true,
  withVoice: true,
} as const;

type CaptureStatus = { readonly title: string; readonly badge: string; readonly badgeColor: string };

async function readXSession() {
  const [userId, csrf] = await Promise.all([
    currentUserId(),
    chrome.cookies.get({ url: "https://x.com/", name: "ct0" }),
  ]);
  return { userId, csrfToken: csrf?.value ?? null };
}

async function readPageHtml(tabId: number): Promise<string | null> {
  try {
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => document.documentElement.outerHTML,
    });
    return typeof injection?.result === "string" ? injection.result : null;
  } catch {
    return null;
  }
}

async function fetchConversationGraphql(focalId: string, signal: AbortSignal) {
  const userId = await currentUserId();
  if (!userId) throw new XThreadArchiveError("Sign in to X in this browser first.");
  const credentials = await readCredentials(userId);
  const data = await Effect.runPromise(
    graphqlRequest(
      userId,
      credentials,
      "TweetDetail",
      { ...TWEET_DETAIL_VARIABLES, focalTweetId: focalId },
      signal,
      readXSession,
    ),
  );
  return conversationFromGraphql(data);
}

async function loadConversation(
  tab: chrome.tabs.Tab,
  focalId: string,
  signal: AbortSignal,
  onPhase: (title: string) => void,
) {
  const tabId = tab.id;
  if (tabId !== undefined) {
    const html = await readPageHtml(tabId);
    if (html) {
      try {
        return conversationFromHtml(html);
      } catch {
        // Fall through when the page has no embedded conversation payload.
      }
    }
  }

  const userId = await currentUserId();
  const credentials = userId ? await readCredentials(userId) : null;
  if (userId && credentials?.queryIds["TweetDetail"]) {
    try {
      return await fetchConversationGraphql(focalId, signal);
    } catch (error) {
      if (!(error instanceof RequestFailure) || error.kind !== "auth") throw error;
    }
  }

  if (tabId === undefined) throw new XThreadArchiveError("Open an X status page first.");
  onPhase("X thread: reloading the post to load replies…");
  return fetchConversationViaPageReload(tabId, 60_000);
}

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
    const page = await loadConversation(tab, focalId, controller.signal, (title) => {
      report({ title, badge: "↻", badgeColor: "#1d9bf0" });
    });
    const observedAt = new Date().toISOString();
    const posts = postsFromConversation(page, focalId, observedAt);
    if (posts.length === 0) throw new XThreadArchiveError("X did not return any posts for this thread.");
    const sourceUrl = tab.url ?? `https://x.com/i/web/status/${focalId}`;
    const capturedAtMs = Date.now();
    const payload = buildThreadOnefilePayload(posts, sourceUrl, capturedAtMs);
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
          fetchResource: (url) => fetchResourceBytes(url),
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
        },
        saveTabInFlight,
      ),
    );

    const statusTitle = outcome.degraded
      ? `X thread saved with ${outcome.missingCount} missing image(s): ${outcome.filename}`
      : `X thread saved: ${outcome.filename}`;
    finishXThreadProgress(tabId, statusTitle, { filename: outcome.filename });
    report({
      title: statusTitle,
      badge: outcome.degraded ? "!" : "OK",
      badgeColor: outcome.degraded ? "#c5221f" : "#188038",
    });
    await notifyXThreadArchive(
      outcome.degraded ? "X thread saved with gaps" : "X thread download started",
      outcome.degraded
        ? `${outcome.filename} (${outcome.missingCount} image(s) missing). Check Downloads.`
        : `${outcome.filename} should appear in your Downloads folder.`,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const statusTitle = `X thread archive failed: ${message.slice(0, 200)}`;
    finishXThreadProgress(tabId, statusTitle, { error: message });
    report({ title: statusTitle, badge: "!", badgeColor: "#c5221f" });
    await notifyXThreadArchive("X thread archive failed", message.slice(0, 240));
    throw error;
  } finally {
    clearInterval(keepAlive);
    controller.abort();
    inFlight.delete(focalId);
  }
}