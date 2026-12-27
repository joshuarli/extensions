import { chromium } from "playwright";
import { Schema } from "effect";
import {
  ScanStateSchema,
  LikesScanStateSchema,
  type ScanState,
  type LikesScanState,
} from "../../x-archive-core/src/storage.ts";
import { FsBookmarksStore, FsLikesStore } from "./fs-store.ts";
import type { XSession } from "./deps.ts";
import { ensureSuiteExtension, suiteWorker } from "./extension.ts";

export interface SeedReport {
  bookmarks: { records: number; folders: number; state: ScanState | null; already: boolean; added?: number; updated?: number };
  likes: { records: number; state: LikesScanState | null; already: boolean; added?: number; updated?: number };
}

function recordIds(records: readonly unknown[]): Set<string> {
  return new Set(records.map((record) => {
    const id = (record as { tweet_id?: unknown } | null)?.["tweet_id"];
    return typeof id === "string" ? id : "";
  }));
}

export function seedMergeCounts(existing: readonly unknown[], incoming: readonly unknown[]): { added: number; updated: number } {
  const seen = recordIds(existing);
  let added = 0, updated = 0;
  for (const record of incoming) {
    const id = (record as { tweet_id?: unknown })["tweet_id"];
    if (typeof id === "string" && seen.has(id)) updated++;
    else { added++; if (typeof id === "string") seen.add(id); }
  }
  return { added, updated };
}

interface CdpDump {
  bookmarks: { records: unknown[]; folders: unknown[]; state: unknown } | null;
  likes: { records: unknown[]; state: unknown } | null;
}

interface SeedCounts {
  bookmarks: number;
  likes: number;
}

async function countsFromExtension(session: XSession, cdpUrl: string, extensionId: string): Promise<SeedCounts> {
  const browser = await chromium.connectOverCDP(cdpUrl, { timeout: 10_000 });
  try {
    const context = browser.contexts()[0];
    if (!context) throw new Error("Helium has no browser context to count archives from.");
    const worker = await suiteWorker(context, extensionId);
    return await worker.evaluate(async (userId: string): Promise<SeedCounts> => {
      const count = (name: string, store: string) =>
        new Promise<number>((resolvePromise, rejectPromise) => {
          const r = indexedDB.open(name);
          r.onupgradeneeded = () => {
            r.result.close();
            rejectPromise(new Error("Legacy archive database not found: " + name));
          };
          r.onsuccess = () => {
            try {
              const db = r.result;
              const req = db.transaction(store, "readonly").objectStore(store).count();
              req.onsuccess = () => resolvePromise(req.result as number);
              req.onerror = () => rejectPromise(req.error);
            } catch (error) {
              rejectPromise(error);
            }
          };
          r.onerror = () => rejectPromise(r.error);
        });
      const out: SeedCounts = { bookmarks: 0, likes: 0 };
      try { out.bookmarks = await count("x-bookmarks-" + userId, "bookmarks"); } catch { /* not created */ }
      try { out.likes = await count("x-likes-" + userId, "likes"); } catch { /* not created */ }
      return out;
    }, session.userId);
  } finally {
    await browser.close();
  }
}

async function dumpFromExtension(session: XSession, cdpUrl: string, extensionId: string): Promise<CdpDump> {
  const browser = await chromium.connectOverCDP(cdpUrl, { timeout: 10_000 });
  try {
    const context = browser.contexts()[0];
    if (!context) throw new Error("Helium has no browser context to seed from.");
    const worker = await suiteWorker(context, extensionId);
    return await worker.evaluate(async (userId: string): Promise<CdpDump> => {
      const open = (name: string) => new Promise<IDBDatabase>((resolvePromise, rejectPromise) => {
        const request = indexedDB.open(name);
        request.onupgradeneeded = () => {
          request.result.close();
          rejectPromise(new Error("Legacy archive database not found: " + name));
        };
        request.onsuccess = () => resolvePromise(request.result);
        request.onerror = () => rejectPromise(request.error);
      });
      const all = (db: IDBDatabase, store: string) => new Promise<unknown[]>((resolvePromise, rejectPromise) => {
        try {
          const request = db.transaction(store, "readonly").objectStore(store).getAll();
          request.onsuccess = () => resolvePromise(request.result as unknown[]);
          request.onerror = () => rejectPromise(request.error);
        } catch (error) {
          rejectPromise(error);
        }
      });
      const get = (db: IDBDatabase, store: string, key: string) => new Promise<unknown>((resolvePromise) => {
        try {
          const request = db.transaction(store, "readonly").objectStore(store).get(key);
          request.onsuccess = () => resolvePromise(request.result as unknown);
          request.onerror = () => resolvePromise(null);
        } catch {
          resolvePromise(null);
        }
      });

      const out: CdpDump = { bookmarks: null, likes: null };

      try {
        const db = await open("x-bookmarks-" + userId);
        out.bookmarks = { records: await all(db, "bookmarks"), folders: await all(db, "folders"), state: await get(db, "state", "latest") };
        db.close();
      } catch { /* Extension archive for bookmarks does not exist yet. */ }

      try {
        const db = await open("x-likes-" + userId);
        out.likes = { records: await all(db, "likes"), state: await get(db, "state", "latest") };
        db.close();
      } catch { /* Extension archive for likes does not exist yet. */ }

      return out;
    }, session.userId);
  } finally {
    await browser.close();
  }
}

export async function seedFromHelium(
  session: XSession,
  cdpUrl: string,
): Promise<SeedReport> {
  const bookmarksStore = new FsBookmarksStore(session.userId);
  const likesStore = new FsLikesStore(session.userId);
  const extensionId = await ensureSuiteExtension(cdpUrl);

  const counts = await countsFromExtension(session, cdpUrl, extensionId).catch(() => null);
  const fsBookmarksCount = (await bookmarksStore.allRecords()).length;
  const fsLikesCount = (await likesStore.allRecords()).length;
  const bookmarksOk = counts !== null && counts.bookmarks === fsBookmarksCount;
  const likesOk = counts !== null && counts.likes === fsLikesCount;

  if (counts && bookmarksOk && likesOk) {
    const report: SeedReport = {
      bookmarks: { records: fsBookmarksCount, folders: 0, state: await bookmarksStore.loadState(), already: true },
      likes: { records: fsLikesCount, state: await likesStore.loadState(), already: true },
    };
    return report;
  }

  const dump = await dumpFromExtension(session, cdpUrl, extensionId);
  const report: SeedReport = {
    bookmarks: { records: 0, folders: 0, state: null, already: false },
    likes: { records: 0, state: null, already: false },
  };

  const fsBookmarks = await bookmarksStore.allRecords();
  if (dump.bookmarks) {
    const { added, updated } = seedMergeCounts(fsBookmarks, dump.bookmarks.records);
    for (const record of dump.bookmarks.records) await bookmarksStore.savePage([record as never]);
    await bookmarksStore.saveFolders(dump.bookmarks.folders as Array<{ id: string; name: string }>);
    const localState = await bookmarksStore.loadState();
    if (!localState && dump.bookmarks.state) await bookmarksStore.saveState(Schema.decodeUnknownSync(ScanStateSchema)(dump.bookmarks.state));
    report.bookmarks = {
      records: (await bookmarksStore.allRecords()).length,
      folders: dump.bookmarks.folders.length,
      state: await bookmarksStore.loadState(),
      already: added === 0,
      added,
      updated,
    };
  } else {
    report.bookmarks.already = true;
    report.bookmarks.records = fsBookmarks.length;
    report.bookmarks.state = await bookmarksStore.loadState();
    report.bookmarks.folders = await bookmarksStore.allFolders().then((folders) => folders.length);
  }

  const fsLikes = await likesStore.allRecords();
  if (dump.likes) {
    const { added, updated } = seedMergeCounts(fsLikes, dump.likes.records);
    for (const record of dump.likes.records) await likesStore.savePage([record as never]);
    const localState = await likesStore.loadState();
    if (!localState && dump.likes.state) await likesStore.saveState(Schema.decodeUnknownSync(LikesScanStateSchema)(dump.likes.state));
    report.likes = {
      records: (await likesStore.allRecords()).length,
      state: await likesStore.loadState(),
      already: added === 0,
      added,
      updated,
    };
  } else {
    report.likes.already = true;
    report.likes.records = fsLikes.length;
    report.likes.state = await likesStore.loadState();
  }

  return report;
}
