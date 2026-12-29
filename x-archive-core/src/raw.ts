import { Schema } from "effect";
import { BookmarkSchema, type RawBookmark } from "./parser.ts";

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

export function rawTweet(record: unknown): unknown {
  return object(record)?.["raw_tweet"];
}

export function decodeBookmark(record: unknown): RawBookmark {
  const decoded = Schema.decodeUnknownSync(BookmarkSchema)(record);
  const raw = rawTweet(record);
  return raw === undefined ? decoded : { ...decoded, raw_tweet: raw };
}
