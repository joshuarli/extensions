import { CollectionStore } from "./store.ts";
import { connectX } from "../../x-client-core/src/client.ts";
import { PROFILE_OPERATIONS, type Operation } from "../../x-archive-core/src/capture.ts";
import { extractLookupUserId, delay } from "../../x-archive-core/src/collector.ts";
import { decodeProfilePage } from "./home.ts";
import { newRun } from "../../x-discovery-core/src/observation.ts";

export interface EnrichOptions {
  outDir: string;
  handles: readonly string[];
  maxPages: number;
  cdpUrl?: string | undefined;
  backend?: string | undefined;
  session?: string | undefined;
  signal: AbortSignal;
  onStatus?: ((message: string) => void) | undefined;
}

export async function enrichCandidates(options: EnrichOptions): Promise<{
  handles: number;
  posts: number;
  failures: string[];
}> {
  if (options.handles.length === 0) throw new Error("enrich needs --handles=a,b.");
  const client = await connectX({
    cdpUrl: options.cdpUrl,
    backend: options.backend,
    session: options.session,
    required: [["UserByScreenName"], [...PROFILE_OPERATIONS]],
    screenName: options.handles[0]?.replace(/^@/u, ""),
    signal: options.signal,
    onStatus: options.onStatus,
  });
  const preferred: Operation[] = ["UserTweets", "UserOriginalsTimeline", "UserTweetsAndReplies", "UserRepliesTimeline"];
  const profileOperation = preferred.find((operation) => client.operations.includes(operation));
  if (!profileOperation) {
    throw new Error("No captured profile timeline operation can serve enrichment. Open a profile on X and retry.");
  }
  const store = new CollectionStore(options.outDir);
  const failures: string[] = [];
  let posts = 0;
  for (const handle of options.handles) {
    if (options.signal.aborted) break;
    options.onStatus?.("Sampling @" + handle + "…");
    try {
      const lookup = await client.request("UserByScreenName", { screen_name: handle.replace(/^@/u, "") }, options.signal);
      const authorId = extractLookupUserId(lookup);
      if (!authorId) throw new Error("profile id not found");
      const run = newRun(client.accountId, "profile", options.maxPages);
      store.beginRun(run);
      let cursor: string | null = null;
      let page = 0;
      let runReason = "budget_reached";
      try {
      while (page < options.maxPages) {
        if (options.signal.aborted) break;
        const data = await client.request(profileOperation, {
          userId: authorId,
          count: 20,
          includePromotedContent: false,
          ...(cursor === null ? {} : { cursor }),
        }, options.signal);
        const observedAt = new Date().toISOString();
        const parsed = decodeProfilePage(data, observedAt, authorId, handle);
        if (!parsed.valid) throw new Error(parsed.detail);
        store.commitPage({
          runId: run.runId,
          accountId: client.accountId,
          feed: "profile",
          page: ++page,
          data,
          posts: parsed.posts,
          cursor: parsed.nextCursor,
          accounting: parsed.accounting,
        });
        posts += parsed.posts.length;
        if (parsed.nextCursor === null || parsed.nextCursor === cursor) break;
        cursor = parsed.nextCursor;
        await delay(1500, options.signal);
      }
      } catch (error) {
        runReason = "failed";
        throw error;
      } finally {
        try {
          store.finishRun(run.runId, options.signal.aborted ? "stopped" : runReason);
        } catch (error) {
          options.onStatus?.("Could not finish the profile run record: "
            + (error instanceof Error ? error.message : String(error)));
        }
      }
    } catch (error) {
      failures.push(handle + ": " + (error instanceof Error ? error.message : String(error)));
    }
  }
  return { handles: options.handles.length - failures.length, posts, failures };
}
