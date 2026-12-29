import { Schema } from "effect";
import { decodeListingPage, type ListingPage } from "../../chatgpt-archive-core/src/index.ts";
import { decodeXshPage } from "../../lib/xsh-tool.ts";

const decode = Schema.decodeUnknownSync(Schema.Struct({
  items: Schema.Array(Schema.Struct({
    id: Schema.String, title: Schema.String, archived: Schema.Boolean,
    createdMs: Schema.Number, updatedMs: Schema.Number,
  })),
  total: Schema.Number,
  nextOffset: Schema.NullOr(Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0))),
}));

export function decodePage(value: unknown, offset: number): ListingPage {
  const page = decode(decodeXshPage("chatgpt/page.xsh", [String(offset)], value,
    () => decodeListingPage(value, offset)));
  if (page.nextOffset !== null && (page.items.length === 0 || page.nextOffset !== offset + page.items.length)) {
    throw new Error("Invalid conversation page offset.");
  }
  return { ...page, items: [...page.items] };
}
