import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { renderSite } from "../src/render.ts";
import { ResearchStore } from "../src/store.ts";
import type { Vendor } from "../src/types.ts";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function vendor(username: string, externalUrl: string): Vendor {
  return {
    username,
    id: username,
    fullName: null,
    score: 1,
    reasons: [],
    postCount: 1,
    totalLikes: 0,
    sampleCaptions: [],
    booths: [],
    hashtags: [],
    details: {
      id: username,
      username,
      fullName: null,
      biography: null,
      externalUrl,
      category: null,
      isBusiness: false,
      isVerified: false,
      followerCount: 0,
      city: null,
      address: null,
    },
  };
}

describe("vendor page rendering", () => {
  it("only links to safe http(s) profile websites", () => {
    const root = mkdtempSync(join(tmpdir(), "oedo-render-"));
    roots.push(root);
    const store = new ResearchStore(root);
    store.init();
    const page = renderSite(store, [], [
      vendor("unsafe", "javascript:alert(1)"),
      vendor("safe", "https://example.com/shop"),
    ]);
    const html = readFileSync(page.vendorsPath, "utf8");
    expect(html).not.toContain("javascript:");
    expect(html).toContain("https://example.com/shop");
  });
});
