import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseProfileLookup, parseProfileTimeline } from "../src/parser.ts";

const read = (name: string): unknown => JSON.parse(readFileSync(new URL(`fixtures/${name}.json`, import.meta.url), "utf8"));
const expected = read("profile-feeds.expected") as Record<string, { terminated: boolean; next: string | null; posts: unknown[] }>;

// x-profile/tests/model.xsh decodes the same pages and expects the same records.
describe("profile feeds shared with x-profile", () => {
  it.each(Object.keys(expected))("decodes %s", (name) => {
    const page = parseProfileTimeline(read(`profile-feeds/${name}`), "2026-01-02T03:04:05.000Z", "100");
    expect(page.valid).toBe(true);
    expect({
      terminated: page.terminated,
      next: page.terminated ? null : page.nextCursor,
      posts: page.posts.map(({ raw_tweet: _, ...post }) => post),
    }).toEqual(expected[name]);
  });

  it("reads the account", () => {
    expect(parseProfileLookup(read("profile-feeds/UserByScreenName/first"))).toMatchObject({ user_id: "100", screen_name: "ada" });
  });
});
