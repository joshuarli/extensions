import { Effect, Result, Schema, type JsonSchema } from "effect";
import {
  invokeResearchOperation, ResearchErrorSchema, researchOperations,
} from "../../research-core/src/operations.ts";
import { STRICT_FIELDS } from "../../research-core/src/contract.ts";

type ObjectSchema = JsonSchema.JsonSchema & {
  type: "object";
  properties?: Record<string, JsonSchema.JsonSchema>;
  required?: string[];
};

function objectSchema(document: JsonSchema.Document<"draft-2020-12">): ObjectSchema {
  // Both kinds of documents here are generated from Structs or a union of Structs.
  return {
    ...document.schema,
    ...(Object.keys(document.definitions).length > 0 ? { $defs: document.definitions } : {}),
    type: "object",
  };
}

const Failure = Schema.Struct({ ok: Schema.Literal(false), error: ResearchErrorSchema });
function resultDocument(output: Schema.Constraint) {
  return Schema.toJsonSchemaDocument(Schema.Union([
    Schema.Struct({ ok: Schema.Literal(true), result: output }),
    Failure,
  ]), STRICT_FIELDS);
}

export const operationTools = researchOperations.map((operation) => ({
  name: operation.id,
  description: operation.description,
  inputSchema: { ...objectSchema(operation.inputDocument), examples: operation.examples },
  outputSchema: objectSchema(resultDocument(operation.output)),
  annotations: { readOnlyHint: operation.effect === "read" },
  _meta: { "io.github.joshuarli.extensions/limits": operation.limits },
}));

export async function runResearchOperation(name: string, input: unknown) {
  const result = await Effect.runPromise(Effect.result(invokeResearchOperation(name, input)));
  return Result.isSuccess(result)
    ? { ok: true as const, result: result.success }
    : { ok: false as const, error: result.failure };
}

export type ResearchOutcome = Awaited<ReturnType<typeof runResearchOperation>>;
