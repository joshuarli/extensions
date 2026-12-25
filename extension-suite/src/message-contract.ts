import { Schema } from "effect";

export const SuiteRequestSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("allow-right-click/toggle"), tabId: Schema.Number }),
  Schema.Struct({ kind: Schema.Literal("allow-right-click/status"), tabId: Schema.Number }),
  Schema.Struct({ kind: Schema.Literal("onefile/save"), tabId: Schema.Number }),
  Schema.Struct({ kind: Schema.Literal("hackernews/archive"), tabId: Schema.Number, itemId: Schema.Number }),
  Schema.Struct({ kind: Schema.Literal("x-thread/archive"), tabId: Schema.Number, tweetId: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("x-thread/progress"), tabId: Schema.Number }),
  Schema.Struct({ kind: Schema.Literal("x-profile/archive"), tabId: Schema.Number, screenName: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("x-profile/progress"), screenName: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("x-profile/stop"), screenName: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("chatgpt/open-dashboard") }),
  Schema.Struct({ kind: Schema.Literal("tansu/save-tab"), tabId: Schema.Number }),
]);

export type SuiteRequest = Schema.Schema.Type<typeof SuiteRequestSchema>;

export const SuiteResponseSchema = Schema.Union([
  Schema.Struct({ ok: Schema.Boolean, error: Schema.optional(Schema.String) }),
  Schema.Struct({ status: Schema.Literals(["on", "off", ""]) }),
  Schema.Struct({
    progress: Schema.Struct({
      active: Schema.Boolean,
      title: Schema.String,
      error: Schema.optional(Schema.String),
      filename: Schema.optional(Schema.String),
    }),
  }),
]);

export type SuiteResponse = Schema.Schema.Type<typeof SuiteResponseSchema>;

export function encodeSuiteResponse(response: SuiteResponse): SuiteResponse {
  return Schema.decodeUnknownSync(SuiteResponseSchema)(response);
}

export function decodeSuiteResponse(message: unknown): SuiteResponse {
  if (message === undefined || message === null) {
    throw new Error("The extension did not answer. Reload dl and try again.");
  }
  return encodeSuiteResponse(message as SuiteResponse);
}

export function isSuiteRequest(message: unknown): message is SuiteRequest {
  try {
    Schema.decodeUnknownSync(SuiteRequestSchema, { onExcessProperty: "error" })(message);
    return true;
  } catch {
    return false;
  }
}
