import { Schema } from "effect";

const FailureKindSchema = Schema.Literals([
  "auth",
  "rate_limit",
  "checkpoint",
  "warning",
  "unrecognized",
  "transport",
  "shape",
  "stopped",
]);

export type InstagramFailureKind = Schema.Schema.Type<typeof FailureKindSchema>;

export class InstagramRequestFailure extends Schema.TaggedError<InstagramRequestFailure>()("InstagramRequestFailure", {
  kind: FailureKindSchema,
  message: Schema.String,
  operation: Schema.String,
  retryAfterMs: Schema.optional(Schema.Number),
}) {
  constructor(kind: InstagramFailureKind, message: string, operation: string, retryAfterMs?: number) {
    super(retryAfterMs === undefined
      ? { kind, message, operation }
      : { kind, message, operation, retryAfterMs });
  }
}

export class InstagramAccountMismatch extends InstagramRequestFailure {
  readonly expected: string;
  readonly actual: string;

  constructor(expected: string, actual: string) {
    super("auth", "The signed-in Instagram account changed. Expected " + expected
      + " but found " + actual + ". No data was saved.", "session");
    this.expected = expected;
    this.actual = actual;
  }
}

const PARKING_KINDS: readonly InstagramFailureKind[] = ["auth", "rate_limit", "checkpoint", "warning", "unrecognized"];

export function parksJob(failure: InstagramRequestFailure): boolean {
  return PARKING_KINDS.includes(failure.kind);
}
