import { join } from "node:path";
import { connectX, operationForFeed } from "../../x-client-core/src/client.ts";
import { collectHomeTimeline, DiscoveryStore, newRun, type Feed } from "../../x-discovery-core/src/index.ts";

export interface DiscoverOptions {
  outDir: string;
  maxPages: number;
  feed: Feed;
  signal: AbortSignal;
  cdpUrl?: string | undefined;
  backend?: string | undefined;
  session?: string | undefined;
  onStatus?: ((message: string) => void) | undefined;
}

export interface CollectSummary {
  runId: string;
  accountId: string;
  pages: number;
  posts: number;
  newPosts: number;
  stopReason: string;
  outDir: string;
}

function report(message: string, onStatus?: (text: string) => void): void {
  onStatus?.(message);
}

export async function collectFeed(options: DiscoverOptions): Promise<CollectSummary> {
  const store = new DiscoveryStore(join(options.outDir, "discovery.db"));
  try {
    const prior = store.runs()[0];
    if (prior && prior.feed !== options.feed) {
      report("Note: the latest observation used " + prior.feed + "; this run uses " + options.feed + ".", options.onStatus);
    }
    const client = await connectX({
      cdpUrl: options.cdpUrl,
      backend: options.backend,
      session: options.session,
      expectedAccountId: prior?.accountId,
      required: [[operationForFeed(options.feed)]],
      feed: options.feed,
      signal: options.signal,
      onStatus: options.onStatus,
    });
    const runId = newRun(client.accountId, options.feed, options.maxPages).runId;
    if (!store.acquireJobLock(client.accountId, runId)) {
      throw new Error("Another discovery run is active for this account. Wait for it to finish.");
    }
    const knownBefore = new Set(store.allPosts().map((post) => post.tweet_id));
    let stopReason = "failed";
    let pages = 0;
    try {
      store.beginRun({
        runId,
        accountId: client.accountId,
        feed: options.feed,
        startedAt: new Date().toISOString(),
        endedAt: null,
        stopReason: null,
        budgetPages: options.maxPages,
      });
      const result = await collectHomeTimeline({
        request: (variables, signal) => client.request(operationForFeed(client.feed), variables, signal),
        savePosts: async () => {},
        readCursor: async () => store.readCheckpoint(runId),
        writeCursor: async () => {},
        commitPage: async (input) => store.commitPage({ ...input, runId, accountId: client.accountId, feed: options.feed }),
        commitFailure: async (failure) => {
          store.saveFailure(runId, failure.page, failure.data, failure.detail);
          report("Page " + failure.page + " saved for inspection: " + failure.detail, options.onStatus);
        },
        onPageStart: () => store.renewJobLock(client.accountId, runId),
        signal: options.signal,
        report: (message) => report(message, options.onStatus),
        maxPages: options.maxPages,
      });
      stopReason = result.reason;
      pages = result.pages;
      const posts = result.posts;
      report("Committed " + posts + " observed posts in " + result.pages + " pages.", options.onStatus);
    } finally {
      try {
        store.finishRun(runId, options.signal.aborted ? "stopped" : stopReason);
      } catch (error) {
        report("Could not finish the run record: " + (error instanceof Error ? error.message : String(error)), options.onStatus);
      }
      try {
        store.releaseJobLock(client.accountId, runId);
      } catch (error) {
        report("Could not release the job lease: " + (error instanceof Error ? error.message : String(error)), options.onStatus);
      }
    }
    const all = store.allPosts();
    return {
      runId,
      accountId: client.accountId,
      pages,
      posts: all.length,
      newPosts: all.filter((post) => !knownBefore.has(post.tweet_id)).length,
      stopReason,
      outDir: options.outDir,
    };
  } finally {
    store.close();
  }
}
