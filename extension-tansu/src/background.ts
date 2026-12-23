import { Effect } from "effect";
import { currentUserId, readCredentials } from "../../extension-x-archive/src/capture.ts";
import { readPreferredLanguageSettings } from "../../extension-youtube-transcript/src/settings.ts";
import { createChatgptSource } from "./chatgpt-source.ts";
import { createTansuClient, type TansuClient } from "./client.ts";
import { runPendingImports } from "./imports.ts";
import { toWebp } from "./page-images.ts";
import { savePage } from "./page.ts";
import { hasEverySiteAccess, readEnabledSources, readTansuConnection } from "./settings.ts";
import { runDueSources } from "./sources.ts";
import { createWebSource } from "./web-source.ts";
import { createXBookmarksSource } from "./x-bookmarks-source.ts";
import { createYouTubeSource, youtubeVideoId } from "./youtube-source.ts";

const alarmName = "tansu/imports",
  KEEP_ALIVE_MS = 20_000,
  REQUEST_GAP_MS = 2_500;

export interface TansuBackground {
  readonly start: () => Promise<void>;
  readonly handleAlarm: (alarm: chrome.alarms.Alarm) => void;
  readonly saveTab: (tab: chrome.tabs.Tab) => Promise<void>;
}

export function createTansuBackground(): TansuBackground {
  const fetch = globalThis.fetch.bind(globalThis),
    linkSources = [
      createYouTubeSource({
        readLanguage: async () => (await readPreferredLanguageSettings()).language,
        now: Date.now,
      }),
    ],
    scheduledSources = [
      createXBookmarksSource({ session: readXSession, readCredentials, fetch, toWebp, now: Date.now, pageGapMs: REQUEST_GAP_MS }),
      createChatgptSource({ fetch, now: Date.now, requestGapMs: REQUEST_GAP_MS }),
    ],
    importLinks = oneAtATime("link", (client) =>
      Effect.promise(hasEverySiteAccess).pipe(
        Effect.flatMap((allowed) =>
          runPendingImports(client, allowed ? [...linkSources, createWebSource(client, { fetch, toWebp, now: Date.now })] : linkSources)),
      )),
    importSources = oneAtATime("scheduled", (client) =>
      Effect.promise(readEnabledSources).pipe(
        Effect.flatMap((enabled) => runDueSources(client, scheduledSources.filter(({ name }) => enabled.includes(name)))),
      ));

  return {
    async start() {
      await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
      if (!(await chrome.alarms.get(alarmName))) {
        await chrome.alarms.create(alarmName, { delayInMinutes: 0.5, periodInMinutes: 1 });
      }
    },
    handleAlarm(alarm) {
      if (alarm.name !== alarmName) return;
      importLinks();
      importSources();
    },
    async saveTab(tab) {
      const connection = await readTansuConnection();
      if (!connection) throw new Error("Connect Tansu in the extension settings first.");
      if (tab.id === undefined || !tab.url) throw new Error("Chrome does not let extensions read this page.");
      const client = createTansuClient(connection);
      if (youtubeVideoId(tab.url)) {
        await Effect.runPromise(client.saveLink(tab.url));
        importLinks();
      } else {
        await runAlive(savePage(client, tab.id));
      }
    },
  };
}

/** Starts a run, or asks the current one to go round again when it ends. */
function oneAtATime<E extends Error>(
  label: string,
  program: (client: TansuClient) => Effect.Effect<void, E>,
): () => void {
  let running: Promise<void> | undefined,
    requested = false;

  async function runRequested(): Promise<void> {
    while (requested) {
      requested = false;
      const connection = await readTansuConnection();
      if (connection) await runAlive(program(createTansuClient(connection)));
    }
  }

  return () => {
    requested = true;
    running ??= runRequested()
      .catch((error: unknown) => console.error(`Tansu ${label} import run failed:`, error))
      .finally(() => {
        running = undefined;
      });
  };
}

async function readXSession() {
  const [userId, csrf] = await Promise.all([
    currentUserId(),
    chrome.cookies.get({ url: "https://x.com/", name: "ct0" }),
  ]);
  return { userId, csrfToken: csrf?.value ?? null };
}

/** Chrome stops an idle worker after 30 seconds, and waiting for a fetch does not count as activity. */
async function runAlive<E extends Error>(program: Effect.Effect<void, E>): Promise<void> {
  const keepAlive = setInterval(() => void chrome.runtime.getPlatformInfo().catch(() => undefined), KEEP_ALIVE_MS);
  try {
    await Effect.runPromise(program);
  } finally {
    clearInterval(keepAlive);
  }
}
