import { Effect, Schema } from "effect";
import type { TansuConnection } from "./connection.ts";

const REQUEST_TIMEOUT_MS = 30_000,
  LEASE_LOST = 409,
  ClientScopeSchema = Schema.Literals(["save", "import", "read"]),
  ClientInfoSchema = Schema.Struct({
    name: Schema.String,
    vaultName: Schema.String,
    scopes: Schema.Array(ClientScopeSchema),
  }),
  ImportClaimSchema = Schema.Struct({
    importId: Schema.String,
    url: Schema.String,
    leaseId: Schema.String,
  }),
  ClaimResponseSchema = Schema.Struct({ claim: Schema.NullOr(ImportClaimSchema) }),
  ImportRecordSchema = Schema.Struct({ importId: Schema.String }),
  ImageSchema = Schema.Struct({ markdown: Schema.String }),
  EmptySchema = Schema.Struct({}),
  SourceClaimSchema = Schema.Struct({
    name: Schema.String,
    cursor: Schema.NullOr(Schema.String),
    leaseId: Schema.String,
  }),
  SourceClaimResponseSchema = Schema.Struct({ claim: Schema.NullOr(SourceClaimSchema) }),
  SourceHealthSchema = Schema.Union([
    Schema.Struct({ kind: Schema.Literal("healthy") }),
    Schema.Struct({ kind: Schema.Literal("failing"), error: Schema.String, action: Schema.String }),
    Schema.Struct({ kind: Schema.Literal("overdue"), action: Schema.String }),
  ]),
  SourceStatusSchema = Schema.Struct({
    name: Schema.String,
    health: SourceHealthSchema,
    lastSuccessAtMs: Schema.NullOr(Schema.Number),
  }),
  SourceListSchema = Schema.Struct({ sources: Schema.Array(SourceStatusSchema) }),
  KnownItemsSchema = Schema.Struct({ externalIds: Schema.Array(Schema.String) }),
  IngestOutcomeSchema = Schema.Union([
    Schema.Struct({
      kind: Schema.Literals(["created", "updated", "unchanged", "keptEdited"]),
      noteId: Schema.String,
      path: Schema.String,
    }),
    Schema.Struct({ kind: Schema.Literal("deleted"), noteId: Schema.String }),
    Schema.Struct({ kind: Schema.Literal("rejected"), message: Schema.String }),
  ]);

const IngestResponseSchema = Schema.Struct({ results: Schema.Tuple([IngestOutcomeSchema]) });

export type ClientInfo = Schema.Schema.Type<typeof ClientInfoSchema>;
export type ClientScope = Schema.Schema.Type<typeof ClientScopeSchema>;
export type ImportClaim = Schema.Schema.Type<typeof ImportClaimSchema>;
export type IngestOutcome = Schema.Schema.Type<typeof IngestOutcomeSchema>;
export type SourceClaim = Schema.Schema.Type<typeof SourceClaimSchema>;
export type SourceStatus = Schema.Schema.Type<typeof SourceStatusSchema>;

export interface IngestItem {
  readonly source: string;
  readonly externalId: string;
  readonly title: string;
  readonly url: string | null;
  readonly capturedAtMs: number;
  readonly markdown: string;
}

export class TansuError extends Schema.TaggedError<TansuError>()("TansuError", {
  message: Schema.String,
  status: Schema.optional(Schema.Number),
}) {}

export interface TansuClient {
  readonly info: Effect.Effect<ClientInfo, TansuError>;
  readonly saveItem: (item: IngestItem) => Effect.Effect<IngestOutcome, TansuError>;
  readonly uploadImage: (webp: Blob) => Effect.Effect<string, TansuError>;
  readonly saveLink: (url: string) => Effect.Effect<void, TansuError>;
  readonly claim: (hosts: readonly string[]) => Effect.Effect<ImportClaim | null, TansuError>;
  readonly complete: (claim: ImportClaim, item: IngestItem) => Effect.Effect<IngestOutcome, TansuError>;
  readonly fail: (claim: ImportClaim, error: string, retryable: boolean) => Effect.Effect<void, TansuError>;
  /** The ids, of at most 100, that were imported before. */
  readonly knownItems: (source: string, externalIds: readonly string[]) => Effect.Effect<ReadonlySet<string>, TansuError>;
  readonly sources: Effect.Effect<readonly SourceStatus[], TansuError>;
  readonly claimSource: (names: readonly string[]) => Effect.Effect<SourceClaim | null, TansuError>;
  readonly checkpointSource: (claim: SourceClaim, cursor: string | null) => Effect.Effect<void, TansuError>;
  readonly finishSource: (claim: SourceClaim, cursor: string, nextInMinutes: number) => Effect.Effect<void, TansuError>;
  readonly failSource: (
    claim: SourceClaim,
    failure: { readonly error: string; readonly action: string; readonly retryInMinutes: number },
  ) => Effect.Effect<void, TansuError>;
  readonly forgetSource: (name: string) => Effect.Effect<void, TansuError>;
}

export function createTansuClient(
  connection: TansuConnection,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch.bind(globalThis),
): TansuClient {
  const request = Effect.fnUntraced(function* <T>(
    schema: Schema.Decoder<T>,
    path: string,
    body?: unknown,
    method = body === undefined ? "GET" : "POST",
  ) {
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        fetchImpl(`${connection.origin}/api/v2/client${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${connection.token}`,
            ...(body === undefined ? {} : { "Content-Type": body instanceof Blob ? body.type : "application/json" }),
          },
          ...(body === undefined ? {} : { body: body instanceof Blob ? body : JSON.stringify(body) }),
          cache: "no-store",
          credentials: "omit",
          redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
        }),
      catch: () => new TansuError({ message: "Tansu cannot be reached." }),
    });
    if (!response.ok) {
      return yield* Effect.fail(
        new TansuError({ message: statusMessage(response.status), status: response.status }),
      );
    }
    return yield* Effect.tryPromise({
      try: async () => Schema.decodeUnknownSync(schema)(await response.json()),
      catch: () => new TansuError({ message: "Tansu sent a response this extension does not understand." }),
    });
  });
  const updateSource = ({ name, leaseId }: SourceClaim, step: string, fields: object) =>
    request(EmptySchema, `/sources/${encodeURIComponent(name)}/${step}`, { leaseId, ...fields }).pipe(Effect.asVoid);
  return {
    info: request(ClientInfoSchema, ""),
    saveItem: (item) =>
      request(IngestResponseSchema, "/items", { items: [item] }).pipe(Effect.map(({ results: [outcome] }) => outcome)),
    uploadImage: (webp) => request(ImageSchema, "/images", webp).pipe(Effect.map(({ markdown }) => markdown)),
    saveLink: (url) => request(ImportRecordSchema, "/imports", { url }).pipe(Effect.asVoid),
    claim: (hosts) =>
      request(ClaimResponseSchema, "/imports/claim", { hosts }).pipe(Effect.map(({ claim }) => claim)),
    complete: ({ importId, leaseId }, item) =>
      request(IngestOutcomeSchema, `/imports/${encodeURIComponent(importId)}/complete`, { leaseId, item }),
    fail: ({ importId, leaseId }, error, retryable) =>
      request(EmptySchema, `/imports/${encodeURIComponent(importId)}/fail`, { leaseId, error, retryable })
        .pipe(Effect.asVoid),
    knownItems: (source, externalIds) =>
      request(KnownItemsSchema, "/items/known", { source, externalIds })
        .pipe(Effect.map((known) => new Set(known.externalIds))),
    sources: request(SourceListSchema, "/sources").pipe(Effect.map(({ sources }) => sources)),
    claimSource: (names) =>
      request(SourceClaimResponseSchema, "/sources/claim", { sources: names }).pipe(Effect.map(({ claim }) => claim)),
    checkpointSource: (claim, cursor) => updateSource(claim, "checkpoint", { cursor }),
    finishSource: (claim, cursor, nextInMinutes) => updateSource(claim, "finish", { cursor, nextInMinutes }),
    failSource: (claim, failure) => updateSource(claim, "fail", failure),
    forgetSource: (name) =>
      request(EmptySchema, `/sources/${encodeURIComponent(name)}`, undefined, "DELETE").pipe(Effect.asVoid),
  };
}

/** Another client holds the lease now, so this one has nothing left to do. */
export const ignoreLostLease = Effect.catch((error: TansuError) =>
  error.status === LEASE_LOST ? Effect.void : Effect.fail(error));

function statusMessage(status: number): string {
  switch (status) {
    case 401:
      return "Tansu rejected the token. Create a new one with tansu client add.";
    case 403:
      return "The token lacks a scope this action needs. Create one with save,import.";
    default:
      return `Tansu answered with HTTP ${status}.`;
  }
}
