import { constants } from "node:buffer";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { Schema } from "effect";
import { decodeXshPage } from "../../lib/xsh-tool.ts";
import { markFollowed, readLedger, setFollowState } from "../../x-discovery-core/src/ledger.ts";
import { FeedSchema, type ObservationRun } from "../../x-discovery-core/src/observation.ts";
import type { CommitPageInput } from "../../x-discovery-core/src/store.ts";

const root = join(import.meta.dirname, "../..");
const prior = Schema.NullOr(Schema.Struct({ accountId: Schema.String, feed: FeedSchema }));
type Action = "latest" | "ids" | "cursor" | "begin" | "finish" | "page" | "failure" | "acquire" | "renew" | "release";

export class CollectionStore {
  private readonly dir: string;
  readonly latest: typeof prior.Type;

  constructor(dir: string) {
    this.dir = dir;
    this.latest = Schema.decodeUnknownSync(prior)(this.invoke("latest"));
  }

  private invoke(action: Action, input?: unknown, body = ""): unknown {
    const result = spawnSync(join(root, "xsh/run"), [join(root, "x-discovery/collection.xsh"), this.dir, action], {
      input: input === undefined ? undefined : JSON.stringify(input) + "\n" + body,
      encoding: "utf8", maxBuffer: constants.MAX_STRING_LENGTH,
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(result.stderr.trim() || "Discovery storage failed: " + action);
    return result.stdout ? JSON.parse(result.stdout) : undefined;
  }

  postIds(): readonly string[] {
    return Schema.decodeUnknownSync(Schema.Array(Schema.String))(this.invoke("ids"));
  }

  readCheckpoint(runId: string): string | null {
    return Schema.decodeUnknownSync(Schema.NullOr(Schema.String))(this.invoke("cursor", runId));
  }

  acquireJobLock(accountId: string, runId: string, at = new Date().toISOString()): boolean {
    return Schema.decodeUnknownSync(Schema.Boolean)(this.invoke("acquire", { accountId, runId, at }));
  }

  renewJobLock(accountId: string, runId: string, at = new Date().toISOString()): void {
    this.invoke("renew", { accountId, runId, at });
  }

  releaseJobLock(accountId: string, runId: string): void {
    this.invoke("release", { accountId, runId });
  }

  beginRun(run: ObservationRun): void {
    Schema.decodeUnknownSync(FeedSchema)(run.feed);
    this.invoke("begin", run);
  }

  finishRun(runId: string, stopReason: string, at = new Date().toISOString()): void {
    this.invoke("finish", { runId, stopReason, at });
  }

  commitPage(input: CommitPageInput): void {
    const { runId, page, cursor, data, posts, accounting, feed } = input;
    const body = JSON.stringify(data);
    this.invoke("page", {
      runId, page, cursor,
      size: Buffer.byteLength(body), accounting: JSON.stringify(accounting),
      posts: posts.map(post => JSON.stringify({ ...post, feed })),
    }, body);
  }

  saveFailure(runId: string, page: number, data: unknown, detail: string): void {
    const body = JSON.stringify(data);
    this.invoke("failure", { runId, page, size: Buffer.byteLength(body), detail }, body);
  }
}

const ledgerScript = "x-discovery/ledger-state.xsh";

export function trackedAuthors(path: string): Set<string> {
  const ids = decodeXshPage(ledgerScript, [path], null, () =>
    readLedger(path).filter(row => row.status === "followed").map(row => row.author_id));
  return new Set(Schema.decodeUnknownSync(Schema.Array(Schema.String))(ids));
}

export function recordFollowState(path: string, author: string, at: string | null): number {
  const count = decodeXshPage(ledgerScript, [path], { author, at }, () =>
    at === null ? setFollowState(path, [author], "seen") : markFollowed(path, [author], at));
  return Schema.decodeUnknownSync(Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)))(count);
}
