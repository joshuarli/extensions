import { Effect } from "effect";
import { readPreferredLanguageSettings } from "../../extension-youtube-transcript/src/settings.ts";
import { createTansuClient } from "./client.ts";
import { runPendingImports } from "./imports.ts";
import { savePage } from "./page.ts";
import { readTansuConnection } from "./settings.ts";
import { createYouTubeSource, youtubeVideoId } from "./youtube-source.ts";

const alarmName = "tansu/imports",
  KEEP_ALIVE_MS = 20_000;

export interface TansuBackground {
  readonly start: () => Promise<void>;
  readonly handleAlarm: (alarm: chrome.alarms.Alarm) => void;
  readonly saveTab: (tab: chrome.tabs.Tab) => Promise<void>;
}

export function createTansuBackground(): TansuBackground {
  const sources = [
    createYouTubeSource({
      readLanguage: async () => (await readPreferredLanguageSettings()).language,
      now: Date.now,
    }),
  ];
  let running: Promise<void> | undefined,
    requested = false;

  async function importPending(): Promise<void> {
    const connection = await readTansuConnection();
    if (connection) await runAlive(runPendingImports(createTansuClient(connection), sources));
  }

  async function runRequested(): Promise<void> {
    while (requested) {
      requested = false;
      await importPending();
    }
  }

  function startRun(): void {
    requested = true;
    running ??= runRequested()
      .catch((error: unknown) => console.error("Tansu import run failed:", error))
      .finally(() => {
        running = undefined;
      });
  }

  return {
    async start() {
      await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
      if (!(await chrome.alarms.get(alarmName))) {
        await chrome.alarms.create(alarmName, { delayInMinutes: 0.5, periodInMinutes: 1 });
      }
    },
    handleAlarm(alarm) {
      if (alarm.name === alarmName) startRun();
    },
    async saveTab(tab) {
      const connection = await readTansuConnection();
      if (!connection) throw new Error("Connect Tansu in the extension settings first.");
      if (tab.id === undefined || !tab.url) throw new Error("Chrome does not let extensions read this page.");
      const client = createTansuClient(connection);
      if (youtubeVideoId(tab.url)) {
        await Effect.runPromise(client.saveLink(tab.url));
        startRun();
      } else {
        await runAlive(savePage(client, tab.id));
      }
    },
  };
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
