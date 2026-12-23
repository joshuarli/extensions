import { Effect, Schema } from "effect";
import type { TansuConnection } from "./settings.ts";

const REQUEST_TIMEOUT_MS = 30_000,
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
}

export function createTansuClient(
  connection: TansuConnection,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch.bind(globalThis),
): TansuClient {
  const request = Effect.fnUntraced(function* <T>(
    schema: Schema.Decoder<T>,
    path: string,
    body?: unknown,
  ) {
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        fetchImpl(`${connection.origin}/api/v2/client${path}`, {
          method: body === undefined ? "GET" : "POST",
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
  };
}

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
