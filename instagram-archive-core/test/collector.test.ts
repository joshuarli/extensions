import { expect, it } from "vitest";
import { collectProfile, collectSaved, parseSample } from "../src/collector.ts";

const node = (code: string) => ({ code, media_type: 1, image_versions2: { candidates: [{ url: "https://example.test/a", width: 100, height: 100 }] } });
const page = (codes: string[], cursor: string | null, next: boolean) => ({ data: { xdt_api__v1__feed__user_timeline_graphql_connection: { edges: codes.map((code) => ({ node: node(code) })), page_info: { end_cursor: cursor, has_next_page: next } } } });

it("scans every profile page and rejects a repeated cursor", async () => {
  const replies = [page(["a", "b"], "x", true), page(["b", "c"], null, false)];
  const after: Array<string | null> = [];
  const result = await collectProfile({ profileQuery: async (_user, cursor) => { after.push(cursor); return replies.shift(); } }, "example");
  expect(after).toEqual([null, "x"]);
  expect(result.ids).toEqual(["a", "b", "c"]);
  expect(result.pages).toBe(2);
  const repeating = { profileQuery: async () => page(["a"], "x", true) };
  await expect(collectProfile(repeating, "example")).rejects.toThrow();
});

it("records saved-grid order while scrolling until the collection stops growing", async () => {
  const grids = [{ ids: ["a", "b"], height: 100 }, { ids: ["b", "c"], height: 200 }, ...Array.from({ length: 5 }, () => ({ ids: ["c"], height: 200 }))];
  const result = await collectSaved({ savedGrid: async () => grids.shift() ?? { ids: ["c"], height: 200 }, scroll: async () => {} });
  expect(result.ids).toEqual(["a", "b", "c"]);
});

it("rejects an invalid or duplicate sample shortcode", () => {
  expect(parseSample("shortid\nabc\ndef\n")).toEqual(["abc", "def"]);
  expect(() => parseSample("shortid\na/b\n")).toThrow();
  expect(() => parseSample("shortid\nabc\nabc\n")).toThrow();
});
