import {
  extractConversationTweetsFromGraphql,
  type ConversationPage,
} from "../../x-archive-core/src/conversation.ts";

type TweetDetailWindow = Window & {
  __dlTweetDetailPayload?: unknown;
  __dlTweetDetailHook?: boolean;
};

function installTweetDetailHook(): void {
  const view = window as TweetDetailWindow;
  if (view.__dlTweetDetailHook) return;
  view.__dlTweetDetailHook = true;
  const original = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const response = original(input, init);
    const url = String(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    if (url.includes("/TweetDetail")) {
      void response.then(async (resolved) => {
        if (!resolved.ok) return;
        try {
          (window as TweetDetailWindow).__dlTweetDetailPayload = await resolved.json();
        } catch {
          // Ignore malformed TweetDetail JSON from the page.
        }
      });
    }
    return response;
  };
}

function readTweetDetailPayload(): unknown {
  return (window as TweetDetailWindow).__dlTweetDetailPayload;
}

function clearTweetDetailPayload(): void {
  (window as TweetDetailWindow).__dlTweetDetailPayload = undefined;
}

export async function fetchConversationViaPageReload(
  tabId: number,
  timeoutMs: number,
): Promise<ConversationPage> {
  await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    func: installTweetDetailHook,
  });
  await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    func: clearTweetDetailPayload,
  });
  await chrome.tabs.reload(tabId);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const [poll] = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: readTweetDetailPayload,
    });
    const body = poll?.result;
    if (body !== undefined && body !== null && typeof body === "object") {
      return extractConversationTweetsFromGraphql(body);
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error("Timed out waiting for X to load the thread on this page.");
}