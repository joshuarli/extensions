import { Clock, Effect, Schema } from "effect";
import { ignoreLostLease, type IngestItem, type SourceClaim, type TansuClient, type TansuError } from "./client.ts";

const RENEW_AFTER_MS = 60_000;

export class PullError extends Schema.TaggedError<PullError>()("PullError", {
  message: Schema.String,
  /** What the reader of the settings page can do about it. */
  action: Schema.String,
  retryInMinutes: Schema.Number,
}) {}

/** Reads one item, or gives null for an item that no longer exists. */
export type SourceItem = Effect.Effect<IngestItem | null, PullError | TansuError>;

export interface SourcePage {
  readonly items: readonly SourceItem[];
  /** Where to continue once every item of this page is saved. */
  readonly cursor: string;
  readonly done: boolean;
}

export interface ScheduledSource {
  readonly name: string;
  readonly everyMinutes: number;
  readonly pull: (client: TansuClient, cursor: string | null) => Effect.Effect<SourcePage, PullError | TansuError>;
}

export const runDueSources = Effect.fnUntraced(function* (
  client: TansuClient,
  sources: readonly ScheduledSource[],
) {
  if (sources.length === 0) return;
  const names = sources.map(({ name }) => name);
  for (;;) {
    const claim = yield* client.claimSource(names),
      source = sources.find(({ name }) => name === claim?.name);
    if (!claim || !source) return;
    yield* runSource(client, source, claim).pipe(
      Effect.catchTag("PullError", ({ message, action, retryInMinutes }) =>
        client.failSource(claim, { error: message, action, retryInMinutes })),
      ignoreLostLease,
    );
  }
});

const runSource = Effect.fnUntraced(function* (client: TansuClient, source: ScheduledSource, claim: SourceClaim) {
  const rejected: string[] = [];
  let cursor = claim.cursor,
    renewedAt = yield* Clock.currentTimeMillis;
  const checkpoint = Effect.fnUntraced(function* () {
    yield* client.checkpointSource(claim, cursor);
    renewedAt = yield* Clock.currentTimeMillis;
  });
  for (;;) {
    const page = yield* source.pull(client, cursor);
    for (const read of page.items) {
      const item = yield* read;
      if (item) {
        const outcome = yield* client.saveItem(item);
        if (outcome.kind === "rejected") rejected.push(`${item.title}: ${outcome.message}`);
      }
      if ((yield* Clock.currentTimeMillis) - renewedAt >= RENEW_AFTER_MS) yield* checkpoint();
    }
    ({ cursor } = page);
    if (page.done) break;
    yield* checkpoint();
  }
  if (rejected.length === 0) return yield* client.finishSource(claim, cursor, source.everyMinutes);
  yield* checkpoint();
  return yield* Effect.fail(
    new PullError({
      message: `Tansu refused ${rejected.length} of the items. ${rejected[0]}`,
      action: "Copy the refused items by hand. New items keep arriving.",
      retryInMinutes: source.everyMinutes,
    }),
  );
});
