import {
  errorMessage,
  requiredElement,
  setStatus,
} from "../../lib/extension-ui.ts";
import {
  ConversationSchema,
  SessionSchema,
  decodeApiResponse,
  decodeValue,
  type ApiRequest,
} from "../../extension-chatgpt/src/messages.ts";
import { conversationIdFromUrl, formatTranscript } from "../../extension-chatgpt/src/model.ts";
import { mountYouTubeTranscriptPopup } from "../../extension-youtube-transcript/src/popup.ts";
import { readTansuConnection } from "../../extension-tansu/src/settings.ts";
import { threadId } from "../../hackernews-archive-core/src/thread.ts";
import { parseProfileScreenName } from "../../x-archive-core/src/capture.ts";
import { parseStatusTweetId } from "../../x-archive-core/src/status-url.ts";
import { isYouTubeUrl } from "../../youtube-transcript-core/src/url.ts";
import { decodeSuiteResponse, type SuiteResponse } from "./message-contract.ts";

const popupContext = "Popup";

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }),
  tabId = tab?.id,
  statusElement = requiredElement<HTMLDivElement>(document, "#status", popupContext),
  arcToggle = requiredElement<HTMLButtonElement>(document, "[data-arc-toggle]", popupContext),
  arcState = requiredElement<HTMLElement>(document, "[data-arc-state]", popupContext),
  onefileSave = requiredElement<HTMLButtonElement>(document, "[data-onefile-save]", popupContext),
  xThreadSection = requiredElement<HTMLElement>(document, "[data-x-thread-section]", popupContext),
  xThreadSave = requiredElement<HTMLButtonElement>(document, "[data-x-thread-save]", popupContext),
  xProfileSection = requiredElement<HTMLElement>(document, "[data-x-profile-section]", popupContext),
  xProfileSave = requiredElement<HTMLButtonElement>(document, "[data-x-profile-save]", popupContext),
  xProfileStop = requiredElement<HTMLButtonElement>(document, "[data-x-profile-stop]", popupContext),
  hnSection = requiredElement<HTMLElement>(document, "[data-hn-section]", popupContext),
  hnSave = requiredElement<HTMLButtonElement>(document, "[data-hn-save]", popupContext),
  chatgptDashboard = requiredElement<HTMLButtonElement>(document, "[data-chatgpt-dashboard]", popupContext),
  chatgptCopy = requiredElement<HTMLButtonElement>(document, "[data-chatgpt-copy-transcript]", popupContext),
  openOptions = requiredElement<HTMLAnchorElement>(document, "[data-open-options]", popupContext),
  tansuSection = requiredElement<HTMLElement>(document, "[data-tansu-section]", popupContext),
  tansuSave = requiredElement<HTMLButtonElement>(document, "[data-tansu-save]", popupContext),
  ytSection = requiredElement<HTMLElement>(document, "[data-yt-section]", popupContext);

openOptions.addEventListener("click", (event) => {
  event.preventDefault();
  void chrome.runtime.openOptionsPage();
});

wireChatgpt();

if (tabId === undefined) {
  setStatus(statusElement, "No active tab.", true);
  arcToggle.disabled = true;
  onefileSave.disabled = true;
} else {
  wireAllowRightClick(tabId);
  wireOnefile(tabId);

  const xTweetId = parseStatusTweetId(tab?.url ?? "");
  if (xTweetId !== null) {
    xThreadSection.hidden = false;
    xThreadSave.addEventListener("click", () => {
      void runXThreadArchive(xTweetId);
    });
  }

  const xScreenName = parseProfileScreenName(tab?.url ?? "");
  if (xScreenName !== null) wireXProfile(tabId, xScreenName);

  const hnItemId = threadId(tab?.url ?? "");
  if (hnItemId !== undefined) {
    hnSection.hidden = false;
    hnSave.addEventListener("click", () => {
      setStatus(statusElement, "Archiving the Hacker News discussion…");
      runSuiteAction(hnSave, { kind: "hackernews/archive", tabId, itemId: hnItemId });
    });
  }

  const chatgptConversationId = conversationIdFromUrl(tab?.url ?? "");
  if (chatgptConversationId !== null) {
    wireChatgptCopy(chatgptConversationId);
  } else {
    chatgptCopy.title = "Open a ChatGPT conversation to copy its transcript";
  }

  if (isYouTubeUrl(tab?.url ?? "")) {
    ytSection.hidden = false;
    mountYouTubeTranscriptPopup({ tabId, root: ytSection });
  }

  if (/^https?:/u.test(tab?.url ?? "") && (await readTansuConnection())) {
    tansuSection.hidden = false;
    tansuSave.addEventListener("click", () => {
      setStatus(statusElement, "Saving to Tansu…");
      runSuiteAction(tansuSave, { kind: "tansu/save-tab", tabId });
    });
  }
}

function wireAllowRightClick(tabId: number): void {
  void send({ kind: "allow-right-click/status", tabId })
    .then((response) => {
      if (!("status" in response)) return;
      const active = response.status === "on";
      arcState.textContent =
        response.status === "" ? "Not active" : active ? "On for this tab" : "Off for this tab";
      arcToggle.textContent = active ? "Disable right-click" : "Enable right-click";
    })
    .catch(() => {
      arcState.textContent = "Unavailable on this page";
    });

  arcToggle.addEventListener("click", () => {
    runSuiteAction(arcToggle, { kind: "allow-right-click/toggle", tabId });
  });
}

function wireOnefile(tabId: number): void {
  onefileSave.addEventListener("click", () => {
    runSuiteAction(onefileSave, { kind: "onefile/save", tabId });
  });
}

function wireChatgpt(): void {
  chatgptDashboard.addEventListener("click", () => {
    runSuiteAction(chatgptDashboard, { kind: "chatgpt/open-dashboard" });
  });
}

function wireChatgptCopy(conversationId: string): void {
  chatgptCopy.disabled = false;
  chatgptCopy.addEventListener("click", () => {
    chatgptCopy.disabled = true;
    setStatus(statusElement, "Copying the conversation transcript…");
    void copyCurrentTranscript(conversationId)
      .then(() => window.close())
      .catch((cause: unknown) => {
        setStatus(statusElement, errorMessage(cause), true);
        chatgptCopy.disabled = false;
      });
  });
}

type ChatgptApiBody = ApiRequest extends infer R ? (R extends ApiRequest ? Omit<R, "kind" | "requestId"> : never) : never;

async function sendChatgptApi(body: ChatgptApiBody): Promise<unknown> {
  const request = { kind: "chatgpt/api", requestId: crypto.randomUUID(), ...body } as ApiRequest;
  const decoded = decodeApiResponse(await chrome.runtime.sendMessage(request));
  if (!decoded) throw new Error("The background service returned an unexpected response.");
  if (!decoded.ok) throw new Error(decoded.error?.message ?? "The ChatGPT request failed.");
  return decoded.value;
}

async function copyCurrentTranscript(conversationId: string): Promise<void> {
  const session = decodeValue(SessionSchema, await sendChatgptApi({ op: "session" }));
  const conversation = decodeValue(
    ConversationSchema,
    await sendChatgptApi({ op: "conversation", accountId: session.accountId, id: conversationId }),
  );
  await copyText(formatTranscript(conversation));
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.focus();
    area.select();
    try {
      if (!document.execCommand("copy")) throw new Error("Couldn't copy the transcript to the clipboard.");
    } finally {
      area.remove();
    }
  }
}

async function runXThreadArchive(tweetId: string): Promise<void> {
  xThreadSave.disabled = true;
  try {
    const started = await send({ kind: "x-thread/archive", tabId, tweetId });
    if ("error" in started && started.error) {
      setStatus(statusElement, started.error, true);
      return;
    }
    const deadline = Date.now() + 10 * 60_000;
    for (;;) {
      const snapshot = await send({ kind: "x-thread/progress", tabId });
      if (!("progress" in snapshot)) {
        setStatus(statusElement, "Could not read archive progress.", true);
        return;
      }
      const { progress } = snapshot;
      setStatus(statusElement, progress.title, Boolean(progress.error));
      if (!progress.active) {
        if (progress.filename || progress.error) {
          setStatus(
            statusElement,
            progress.error
              ? progress.title
              : `${progress.title} Check Downloads and the dl icon badge on this tab.`,
            Boolean(progress.error),
          );
        } else if (progress.title.includes("No X thread archive is running")) {
          // Race: archive has not started yet.
        } else {
          return;
        }
        if (progress.filename || progress.error) return;
      }
      if (Date.now() > deadline) {
        setStatus(statusElement, "Archive is still running — watch the dl badge on this tab.", true);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  } catch (cause: unknown) {
    setStatus(statusElement, errorMessage(cause), true);
  } finally {
    xThreadSave.disabled = false;
  }
}

function wireXProfile(tabId: number, screenName: string): void {
  const readProgress = async () => {
    const response = await send({ kind: "x-profile/progress", screenName });
    if (!("progress" in response)) throw new Error("Could not read the download's progress.");
    return response.progress;
  };
  const follow = async () => {
    xProfileSave.disabled = true;
    xProfileStop.hidden = false;
    try {
      for (;;) {
        const progress = await readProgress();
        setStatus(statusElement, progress.title, Boolean(progress.error));
        if (!progress.active) return;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    } finally {
      xProfileSave.disabled = false;
      xProfileStop.hidden = true;
      xProfileStop.disabled = false;
    }
  };
  const showFailure = (cause: unknown) => setStatus(statusElement, errorMessage(cause), true);

  xProfileSection.hidden = false;
  xProfileSave.addEventListener("click", () => {
    void send({ kind: "x-profile/archive", tabId, screenName }).then(follow).catch(showFailure);
  });
  xProfileStop.addEventListener("click", () => {
    xProfileStop.disabled = true;
    void send({ kind: "x-profile/stop", screenName }).catch(showFailure);
  });
  void readProgress().then((progress) => progress.active ? follow() : undefined).catch(showFailure);
}

function runSuiteAction(button: HTMLButtonElement, request: unknown): void {
  button.disabled = true;
  void send(request)
    .then((response) => {
      if ("error" in response && response.error) {
        setStatus(statusElement, response.error, true);
        button.disabled = false;
        return;
      }
      window.close();
    })
    .catch((cause: unknown) => {
      setStatus(statusElement, errorMessage(cause), true);
      button.disabled = false;
    });
}

async function send(request: unknown): Promise<SuiteResponse> {
  return decodeSuiteResponse(await chrome.runtime.sendMessage(request));
}
