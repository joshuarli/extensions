import { decodeXshPage } from "../../lib/xsh-tool.ts";
import { Schema } from "effect";
import { parseHomeTimeline, parseProfileSample, type ParsedHomeTimeline } from "../../x-discovery-core/src/parser.ts";
import { DiscoveredPostSchema } from "../../x-discovery-core/src/post.ts";

const count = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));
const accounting = Schema.Struct({
  total: count, posts: count, cursors: count, nonPost: count, unavailable: count,
  unsupported: count, postBearingUnsupported: count, modulePosts: count,
});
const decodeTimeline = Schema.decodeUnknownSync(Schema.Union([
  Schema.Struct({
    valid: Schema.Literal(true), posts: Schema.Array(DiscoveredPostSchema),
    nextCursor: Schema.NullOr(Schema.String), accounting,
  }),
  Schema.Struct({ valid: Schema.Literal(false), detail: Schema.String, accounting }),
]));

function decode(value: unknown) {
  const parsed = decodeTimeline(value);
  return parsed.valid ? { ...parsed, posts: [...parsed.posts] } : parsed;
}

export function decodeHomePage(data: unknown, observedAt: string): ParsedHomeTimeline {
  return decode(decodeXshPage("x-discovery/decode.xsh", [observedAt], data,
    () => parseHomeTimeline(data, observedAt)));
}

export function decodeProfilePage(data: unknown, observedAt: string, authorId: string, handle: string) {
  return decode(decodeXshPage("x-discovery/decode.xsh", [observedAt, authorId, handle], data,
    () => parseProfileSample(data, observedAt, authorId, handle)));
}
