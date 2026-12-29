import { constants } from "node:buffer";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { Schema } from "effect";
import { parseHomeTimeline, type ParsedHomeTimeline } from "../../x-discovery-core/src/parser.ts";
import { DiscoveredPostSchema } from "../../x-discovery-core/src/post.ts";

const root = join(import.meta.dirname, "../..");
const count = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));
const accounting = Schema.Struct({
  total: count, posts: count, cursors: count, nonPost: count, unavailable: count,
  unsupported: count, postBearingUnsupported: count, modulePosts: count,
});
const decode = Schema.decodeUnknownSync(Schema.Union([
  Schema.Struct({
    valid: Schema.Literal(true), posts: Schema.Array(DiscoveredPostSchema),
    nextCursor: Schema.NullOr(Schema.String), accounting,
  }),
  Schema.Struct({ valid: Schema.Literal(false), detail: Schema.String, accounting }),
]));

export function decodeHomePage(data: unknown, observedAt: string): ParsedHomeTimeline {
  const result = spawnSync(join(root, "xsh/run"), [join(root, "x-discovery/decode.xsh"), observedAt], {
    encoding: "utf8", input: JSON.stringify(data) ?? "null", maxBuffer: constants.MAX_STRING_LENGTH,
  });
  if (result.error) throw result.error;
  // Keep the SDK for documents outside the pinned XSH JSON size or integer range.
  if (result.status === 4) return parseHomeTimeline(data, observedAt);
  if (result.status !== 0) throw new Error(result.stderr.trim() || "Home timeline decoding failed.");
  const parsed = decode(JSON.parse(result.stdout));
  return parsed.valid ? { ...parsed, posts: [...parsed.posts] } : parsed;
}
