import { Effect, Schema } from "effect";
import { ignoreLostLease, type ImportClaim, type IngestItem, type TansuClient, type TansuError } from "./client.ts";

const MAX_IMPORTS_PER_RUN = 25;

/** The server reads this host as every host. */
export const ANY_HOST = "*";

export class SourceError extends Schema.TaggedError<SourceError>()("SourceError", {
  message: Schema.String,
  retryable: Schema.Boolean,
}) {}

export interface ImportSource {
  readonly hosts: readonly string[];
  readonly read: (url: URL) => Effect.Effect<IngestItem, SourceError>;
}

export const runPendingImports = Effect.fnUntraced(function* (
  client: TansuClient,
  sources: readonly ImportSource[],
) {
  const hosts = sources.flatMap((source) => source.hosts);
  for (let count = 0; count < MAX_IMPORTS_PER_RUN; count++) {
    const claim = yield* client.claim(hosts);
    if (!claim) return;
    yield* runImport(client, sources, claim);
  }
});

function runImport(
  client: TansuClient,
  sources: readonly ImportSource[],
  claim: ImportClaim,
): Effect.Effect<void, TansuError> {
  return readClaim(sources, claim).pipe(
    Effect.matchEffect({
      onFailure: (error) => client.fail(claim, error.message, error.retryable),
      onSuccess: (item) => client.complete(claim, item).pipe(Effect.asVoid),
    }),
    ignoreLostLease,
  );
}

function readClaim(
  sources: readonly ImportSource[],
  claim: ImportClaim,
): Effect.Effect<IngestItem, SourceError> {
  if (!URL.canParse(claim.url)) {
    return Effect.fail(new SourceError({ message: "The saved link is not a web address.", retryable: false }));
  }
  const url = new URL(claim.url),
    source = sources.find(({ hosts }) => hosts.includes(url.hostname) || hosts.includes(ANY_HOST));
  return source
    ? source.read(url)
    : Effect.fail(new SourceError({ message: `No importer reads ${url.hostname}.`, retryable: false }));
}
