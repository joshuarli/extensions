import { Effect, Schema } from "effect";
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

function packetEffect(action: () => Promise<PacketManifest>): Effect.Effect<PacketManifest, ResearchError> {
  return Effect.tryPromise({
    try: action,
    catch: (error) => error instanceof PacketError ? error.failure : {
      kind: "execution", code: "packet-io", message: "Check the packet path, parent directory, and filesystem permissions.",
    },
  });
}

const DirectoryInput = Schema.Struct({ directory: PacketDirectorySchema });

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
] as const;

export type ResearchOperationId = typeof researchOperations[number]["id"];

export function invokeResearchOperation(id: unknown, input: unknown) {
  const operation = researchOperations.find((candidate) => candidate.id === id);
  if (operation !== undefined) return operation.invoke(input);
  return Effect.fail<ResearchError>({
    kind: "usage", code: "unknown-operation", message: "Select an operation from the research registry.",
  });
}
