import { Schema } from "effect";

export const STRICT_FIELDS = { onExcessProperty: "error" } as const;
export const MAX_DIRECTORY_LENGTH = 4_096;
export const MAX_QUESTION_LENGTH = 2_048;

export function maxCodePoints(limit: number) {
  return Schema.makeFilter<string>((value) => {
    let count = 0;
    for (const _ of value) {
      if (++count > limit) return false;
    }
    return true;
  }, {
    expected: `a string of at most ${limit} Unicode code points`,
    toJsonSchema: () => ({ maxLength: limit }),
  });
}

export const PacketDirectorySchema = Schema.String.check(
  Schema.isMinLength(1),
  maxCodePoints(MAX_DIRECTORY_LENGTH),
  Schema.isPattern(/^[^\0]+$/u),
);

export const ResearchQuestionSchema = Schema.String.check(
  maxCodePoints(MAX_QUESTION_LENGTH),
  Schema.isPattern(/\S/u),
);

const ErrorMessage = Schema.String.check(Schema.isMinLength(1), maxCodePoints(256));
const UsageFailure = Schema.Struct({
  kind: Schema.Literal("usage"),
  code: Schema.Literals(["unknown-operation", "invalid-input"]),
  message: ErrorMessage,
});
const ExecutionFailure = Schema.Struct({
  kind: Schema.Literal("execution"),
  code: Schema.Literals([
    "packet-exists", "packet-not-found", "packet-incomplete", "packet-invalid", "packet-io", "invalid-result",
    "capability-unavailable", "artifact-invalid", "record-not-found", "evidence-invalid", "content-copy-indeterminate",
    "view-protected", "view-write-failed", "views-busy", "views-partial",
  ]),
  message: ErrorMessage,
});

export const ResearchErrorSchema = Schema.Union([UsageFailure, ExecutionFailure]);
export const researchErrorDocument = Schema.toJsonSchemaDocument(ResearchErrorSchema, STRICT_FIELDS);
export type ResearchError = typeof ResearchErrorSchema.Type;
export type ResearchExecutionError = typeof ExecutionFailure.Type;
