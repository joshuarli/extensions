import { Effect, Schema } from "effect";
import { MAX_DEFUDDLE_ARCHIVE_BYTES } from "../../research-acquire/src/onefile-evidence.ts";
import { hostImportSchema, MAX_IMPORT_SIZE } from "../../research-search/src/search.ts";
import { IngestResult, ImportResult, ingestOffline, readHostSearch, saveHostSearch } from "./offline-acquire.ts";
import { Claim, Passage, Range, Report, Verified, checkPassageProvenance, exportClaim, exportPacketViews, saveClaim, verifyClaim } from "./offline-evidence.ts";
import { invalidInput as rejectInput, line, OfflineError, RecordId } from "./offline-records.ts";
import {
  publicationDateFilterSchema, publicationDateInputSchema, publicationDateRecord, recordSourcePublicationDate,
} from "./store/publication-dates.ts";
import { publicationQueryCoverageSchema, querySourceIndex, rebuildSourceIndex, sourceIndexQuerySchema } from "./store/source-index.ts";
import { readSourceDerivativePassage } from "./store/source-revisions.ts";
import {
  MAX_DIRECTORY_LENGTH, MAX_QUESTION_LENGTH, PacketDirectorySchema, ResearchQuestionSchema, STRICT_FIELDS,
  type ResearchError,
} from "./contract.ts";
import { createPacket, MAX_MANIFEST_BYTES, openPacket, PacketError, PacketManifestSchema, type PacketManifest } from "./packet.ts";

export { researchErrorDocument, ResearchErrorSchema, type ResearchError } from "./contract.ts";

type OperationDefinition<
  Id extends string,
  Input extends Schema.ConstraintDecoder<unknown>,
  Output extends Schema.ConstraintDecoder<unknown>,
> = {
  readonly id: Id;
  readonly description: string;
  readonly input: Input;
  readonly output: Output;
  readonly effect: "read" | "write";
  readonly limits: Readonly<Record<string, number>>;
  readonly examples: readonly Input["Type"][];
  readonly handler: (input: Input["Type"]) => Effect.Effect<Output["Type"], ResearchError>;
};

function isPlainInput(input: unknown): boolean {
  if (typeof input !== "object" || input === null) return false;
  const prototype: unknown = Object.getPrototypeOf(input);
  return (prototype === Object.prototype || prototype === null)
    && Reflect.ownKeys(input).every((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      return typeof key === "string" && descriptor?.enumerable === true && "value" in descriptor;
    });
}

function invalidInput(): ResearchError {
  return { kind: "usage", code: "invalid-input", message: "Use the operation's input schema and respect its limits." };
}

export function defineResearchOperation<
  const Id extends string, Input extends Schema.ConstraintDecoder<unknown>, Output extends Schema.ConstraintDecoder<unknown>,
>(definition: OperationDefinition<Id, Input, Output>) {
  const { handler, ...metadata } = definition;
  const decodeInput = Schema.decodeUnknownEffect(definition.input, STRICT_FIELDS);
  const decodeOutput = Schema.decodeUnknownEffect(definition.output, STRICT_FIELDS);
  return {
    ...metadata,
    inputDocument: Schema.toJsonSchemaDocument(definition.input, STRICT_FIELDS),
    outputDocument: Schema.toJsonSchemaDocument(definition.output, STRICT_FIELDS),
    invoke: (input: unknown) => {
      if (!isPlainInput(input)) return Effect.fail(invalidInput());
      return decodeInput(input).pipe(
        Effect.mapError(invalidInput),
        Effect.flatMap(handler),
        Effect.flatMap((result) => decodeOutput(result).pipe(Effect.mapError((): ResearchError => ({
          kind: "execution", code: "invalid-result", message: "The operation produced a result outside its schema.",
        })))),
      );
    },
  };
}

function packetEffect<T>(action: () => Promise<T>): Effect.Effect<T, ResearchError> {
  return Effect.tryPromise({
    try: action,
    catch: (error) => error instanceof PacketError || error instanceof OfflineError ? error.failure : {
      kind: "execution", code: "packet-io", message: "Check the packet path, parent directory, and filesystem permissions.",
    },
  });
}

const Directory = { directory: PacketDirectorySchema };
const DirectoryInput = Schema.Struct(Directory);
const ByClaim = Schema.Struct({ ...Directory, id: RecordId });
const ExportInput = Schema.Struct({
  ...Directory,
  id: Schema.optionalKey(RecordId),
  writeViews: Schema.optionalKey(Schema.Boolean.annotate({ description: "Replace both generated packet views from all verified claims." })),
}).check(Schema.makeFilter((input) => input.id !== undefined || input.writeViews === true, {
  toJsonSchema: () => ({ anyOf: [
    { required: ["id"] },
    { required: ["writeViews"], properties: { writeViews: { const: true } } },
  ] }),
}));
const exampleDirectory = { directory: "packet" };
const exampleDigest = "a".repeat(64);
const queryOutput = Schema.Union([
  Schema.Struct({ kind: Schema.Literals(["index-missing", "index-stale"]) }),
  Schema.Struct({
    kind: Schema.Literal("complete"), passages: Schema.Array(Passage),
    publicationCoverage: Schema.optionalKey(publicationQueryCoverageSchema),
  }),
]);
const noCapability = (message: string) => Effect.fail<ResearchError>({
  kind: "execution", code: "capability-unavailable", message,
});

export const researchOperations = [
  defineResearchOperation({
    id: "init",
    description: "Create a research packet in a new directory under an existing parent.",
    input: Schema.Struct({ directory: PacketDirectorySchema, question: ResearchQuestionSchema }),
    output: PacketManifestSchema,
    effect: "write",
    limits: { directoryLength: MAX_DIRECTORY_LENGTH, questionLength: MAX_QUESTION_LENGTH },
    examples: [{ directory: "packet", question: "How did bzip2's file format evolve?" }],
    handler: ({ directory, question }) => packetEffect(() => createPacket(directory, question)),
  }),
  defineResearchOperation({
    id: "status",
    description: "Read a packet's identity and research question from its manifest.",
    input: DirectoryInput,
    output: PacketManifestSchema,
    effect: "read",
    limits: { directoryLength: MAX_DIRECTORY_LENGTH, manifestBytes: MAX_MANIFEST_BYTES },
    examples: [{ directory: "packet" }],
    handler: ({ directory }) => packetEffect(() => openPacket(directory)),
  }),
  defineResearchOperation({
    id: "import-search",
    description: "Save a bounded host-agent result batch. No search provider is called.",
    input: Schema.Struct({ ...Directory, ...hostImportSchema.fields }),
    output: ImportResult,
    effect: "write",
    limits: { results: MAX_IMPORT_SIZE },
    examples: [{ ...exampleDirectory, importId: "seed", query: "bzip history",
      results: [{ url: "https://example.com/bzip", title: "An example archival lead" }] }],
    handler: ({ directory, ...input }) => packetEffect(() => saveHostSearch(directory, input)),
  }),
  defineResearchOperation({
    id: "read-search",
    description: "Reopen a saved host-result batch by its import ID.",
    input: Schema.Struct({ ...Directory, importId: hostImportSchema.fields.importId }),
    output: ImportResult,
    effect: "read",
    limits: { results: MAX_IMPORT_SIZE },
    examples: [{ ...exampleDirectory, importId: "seed" }],
    handler: ({ directory, importId }) => packetEffect(() => readHostSearch(directory, importId)),
  }),
  defineResearchOperation({
    id: "ingest-onefile",
    description: "Preserve a local appended Onefile archive and record its inert Defuddle text derivative.",
    input: Schema.Struct({ ...Directory, archive: PacketDirectorySchema, requestedUrl: Schema.optionalKey(line(2048)) }),
    output: IngestResult,
    effect: "write",
    limits: { archiveBytes: MAX_DEFUDDLE_ARCHIVE_BYTES },
    examples: [{ ...exampleDirectory, archive: "source.u.zip.html" }],
    handler: ({ directory, archive, requestedUrl }) => packetEffect(() => ingestOffline(directory, archive, requestedUrl)),
  }),
  defineResearchOperation({
    id: "reindex",
    description: "Rebuild the disposable full-text index from verified packet derivatives.",
    input: DirectoryInput,
    output: Schema.Struct({ derivatives: Schema.Int, passages: Schema.Int }),
    effect: "write",
    limits: {},
    examples: [exampleDirectory],
    handler: ({ directory }) => packetEffect(() => rebuildSourceIndex(directory)),
  }),
  defineResearchOperation({
    id: "record-publication-date",
    description: "Record a source-asserted publication day from one complete canonical line in the same raw revision.",
    input: Schema.Struct({ ...Directory, ...publicationDateInputSchema.fields }),
    output: publicationDateRecord,
    effect: "write",
    limits: {},
    examples: [{ ...exampleDirectory, revisionId: exampleDigest, publicationDate: "2001-04-14",
      evidence: { derivativeId: exampleDigest, startByte: 240, endByte: 261 } }],
    handler: ({ directory, ...assertion }) => packetEffect(async () => {
      await openPacket(directory);
      return recordSourcePublicationDate(directory, assertion).catch(() => {
        throw new OfflineError({ kind: "execution", code: "evidence-invalid",
          message: "Use the complete labeled publication line from the same raw revision and check for an existing conflicting assertion." });
      });
    }),
  }),
  defineResearchOperation({
    id: "query",
    description: "Find canonical derivative passages with optional inclusive publication bounds. A dated empty result means no known dated match. Publication coverage counts the distinct matching undated revisions excluded.",
    input: Schema.Struct({
      ...Directory, ...sourceIndexQuerySchema.fields, publication: Schema.optionalKey(publicationDateFilterSchema),
    }),
    output: queryOutput,
    effect: "read",
    limits: {},
    examples: [{ ...exampleDirectory, text: "bzip" }, { ...exampleDirectory, text: "bzip", sourceId: exampleDigest,
      publication: { from: "2001-04-01", through: "2001-04-30" }, limit: 1 }],
    handler: ({ directory, publication, ...input }) => packetEffect(async () => {
      const result = await querySourceIndex(directory, input, publication);
      return result.kind === "complete" ? { ...result, passages: result.passages.map(checkPassageProvenance) } : result;
    }),
  }),
  defineResearchOperation({
    id: "read",
    description: "Resolve a verified derivative passage by UTF-8 byte range.",
    input: Schema.Struct({ ...Directory, ...Range.fields }),
    output: Passage,
    effect: "read",
    limits: {},
    examples: [{ ...exampleDirectory, derivativeId: exampleDigest, startByte: 0, endByte: 20 }],
    handler: ({ directory, ...range }) => packetEffect(async () => {
      const passage = await readSourceDerivativePassage(directory, range).catch(() => {
        throw new OfflineError({ kind: "execution", code: "evidence-invalid",
          message: "The derivative or its UTF-8 byte range could not be verified." });
      });
      if (passage === null) throw new OfflineError({ kind: "execution", code: "record-not-found",
        message: "Select an existing derivative ID." });
      return checkPassageProvenance(passage);
    }),
  }),
  defineResearchOperation({
    id: "claim",
    description: "Save an immutable claim with exact supporting and opposing passage locators.",
    input: Schema.Struct({ ...Directory, ...Claim.fields }),
    output: Verified,
    effect: "write",
    limits: {},
    examples: [{ ...exampleDirectory, id: "history", text: "The sources disagree about the date.", eventDate: null,
      references: [{ sourceId: exampleDigest, revisionId: exampleDigest, derivativeId: exampleDigest,
        rawSha256: exampleDigest, sha256: exampleDigest, startByte: 0, endByte: 20,
        passage: "An illustrative cite", relation: "supports" }] }],
    handler: ({ directory, ...claim }) => packetEffect(() => saveClaim(directory, claim)),
  }),
  defineResearchOperation({
    id: "verify",
    description: "Recheck a stored claim's citation bytes and conservative copy groups.",
    input: ByClaim,
    output: Verified,
    effect: "read",
    limits: {},
    examples: [{ ...exampleDirectory, id: "history" }],
    handler: ({ directory, id }) => packetEffect(() => verifyClaim(directory, id)),
  }),
  defineResearchOperation({
    id: "export",
    description: "Return one verified claim by ID, or opt in to refresh both packet views from all verified claims.",
    input: ExportInput,
    output: Report,
    effect: "write",
    limits: {},
    examples: [{ ...exampleDirectory, id: "history" }, { ...exampleDirectory, writeViews: true }],
    handler: ({ directory, id, writeViews }) => packetEffect(() => {
      if (writeViews) return exportPacketViews(directory, id);
      if (id === undefined) rejectInput("Supply a claim ID for return-only export.");
      return exportClaim(directory, id);
    }),
  }),
  defineResearchOperation({
    id: "fetch",
    description: "Check live acquisition availability. Browser capture and public PDF extraction are blocked here.",
    input: Schema.Struct({ ...Directory, url: line(2048) }),
    output: Schema.Struct({}),
    effect: "read",
    limits: {},
    examples: [{ ...exampleDirectory, url: "https://example.com/article" }],
    handler: () => noCapability("Live browser capture and public PDF extraction are unqualified. Use ingest-onefile with a local archive."),
  }),
  defineResearchOperation({
    id: "search",
    description: "Check live search availability. This deployment has no configured provider.",
    input: Schema.Struct({ ...Directory, query: hostImportSchema.fields.query }),
    output: Schema.Struct({}),
    effect: "read",
    limits: {},
    examples: [{ ...exampleDirectory, query: "bzip history" }],
    handler: () => noCapability("No live search provider is configured. Use import-search with a host-result batch."),
  }),
] as const;

export type ResearchOperationId = typeof researchOperations[number]["id"];

export function invokeResearchOperation(id: "init" | "status", input: unknown): Effect.Effect<PacketManifest, ResearchError>;
export function invokeResearchOperation(id: unknown, input: unknown): Effect.Effect<object, ResearchError>;
export function invokeResearchOperation(id: unknown, input: unknown): Effect.Effect<object, ResearchError> {
  const operation = researchOperations.find((candidate) => candidate.id === id);
  if (operation !== undefined) return operation.invoke(input);
  return Effect.fail<ResearchError>({
    kind: "usage", code: "unknown-operation", message: "Select an operation from the research registry.",
  });
}
