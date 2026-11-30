import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseProfileData, parseSearchData } from "../src/parse.ts";

const fixture = (name: string): unknown => JSON.parse(readFileSync(fileURLToPath(new URL("fixtures/" + name, import.meta.url)), "utf8"));

describe("keyword search parsing", () => {
  it("keeps photos and image-only carousels but drops videos", () => {
    const data = fixture("search-page.json") as Record<string, unknown>;
    const page = parseSearchData(data["data"] as Record<string, unknown>, "oedo antique market");
    expect(page.posts).toHaveLength(3);
    expect(page.posts.map((post) => post.postType)).toEqual(["carousel", "photo", "carousel"]);
    expect(page.skippedVideos).toBe(1);
    expect(page.hasNext).toBe(true);
    expect(page.cursor).toBe("cursor-2");
  });

  it("takes the largest image candidate per slide and extracts tags", () => {
    const data = fixture("search-page.json") as Record<string, unknown>;
    const page = parseSearchData(data["data"] as Record<string, unknown>, "oedo antique market");
    const photo = page.posts.find((post) => post.postType === "photo");
    expect(photo).toBeDefined();
    expect(photo!.images).toHaveLength(1);
    expect(photo!.images[0]!.width).toBeGreaterThan(0);
    expect(photo!.author.username).not.toBe("");

    type TaggedFixture = { data: { xdt_fbsearch__top_serp_graphql: { edges: { node: { items?: { caption: { text: string } }[] } }[] } } };
    const tagged = JSON.parse(JSON.stringify(data)) as TaggedFixture;
    const mediaEdge = tagged.data.xdt_fbsearch__top_serp_graphql.edges.find((edge) => (edge.node.items?.length ?? 0) > 0)!;
    mediaEdge.node.items![0]!.caption.text += " #骨董市 @dealer";
    const reparsed = parseSearchData(tagged.data as unknown as Record<string, unknown>, "oedo antique market");
    expect(reparsed.posts[0]!.hashtags).toContain("骨董市");
    expect(reparsed.posts[0]!.mentions).toContain("dealer");
  });

  it("treats an explicit null result as an empty page", () => {
    const page = parseSearchData({ xdt_fbsearch__top_serp_graphql: null }, "no results");
    expect(page.recognized).toBe(true);
    expect(page.posts).toHaveLength(0);
    expect(page.hasNext).toBe(false);
  });

  it("flags a changed search response instead of silently finishing", () => {
    const page = parseSearchData({ unexpected: true }, "oedo antique market");
    expect(page.recognized).toBe(false);
    expect(page.posts).toHaveLength(0);
    expect(page.hasNext).toBe(false);
  });

  it("decodes the vendor profile query", () => {
    const data = fixture("profile.json") as Record<string, unknown>;
    const profile = parseProfileData(data["data"] as Record<string, unknown>);
    expect(profile?.username).toBe("masashi.inoue.311");
    expect(profile?.externalUrl).toBe("http://www.tankyodo.com/");
    expect(profile?.isBusiness).toBe(true);
    expect(profile?.followerCount).toBe(3284);
  });
});
