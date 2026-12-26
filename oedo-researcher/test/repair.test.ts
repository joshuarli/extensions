import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { InstagramClient } from "../../instagram-client-core/src/index.ts";
import { repairMedia } from "../src/repair.ts";
import { ResearchStore } from "../src/store.ts";
import type { ResearchPost } from "../src/types.ts";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const post: ResearchPost = {
  shortcode: "ABC123",
  mediaId: "1",
  author: { id: "1", username: "shop", fullName: "Shop", isVerified: false },
  caption: "Oedo Antique Market",
  hashtags: [],
  mentions: [],
  takenAt: null,
  likeCount: 0,
  commentCount: 0,
  postType: "carousel",
  images: [
    { url: "https://example.com/one.jpg", width: 10, height: 10 },
    { url: "https://example.com/expired.jpg", width: 10, height: 10 },
  ],
  sourceQuery: "oedo antique market",
};

describe("media repair", () => {
  it("refreshes expired URLs and fills missing files", async () => {
    const root = mkdtempSync(join(tmpdir(), "oedo-repair-"));
    roots.push(root);
    const store = new ResearchStore(root);
    store.init();
    store.appendPost(post);
    const foreign = store.imagePath("ABC123", 1) + ".part";
    writeFileSync(foreign, "foreign repair stage");

    const client = {
      mediaBytes: async (url: string) => {
        if (url === "https://example.com/expired.jpg") throw new Error("HTTP 403");
        return new Uint8Array([1, 2, 3]);
      },
      postPage: async () => [
        { url: "https://example.com/fresh.jpg", kind: "image", width: 10, height: 10 },
        { url: "https://example.com/fresh-two.jpg", kind: "image", width: 10, height: 10 },
      ],
    } as unknown as InstagramClient;

    const result = await repairMedia(
      { maxBytes: 0, maxImagesPerPost: 12, limit: 0 },
      { client, store, signal: new AbortController().signal, report: () => {}, pause: async () => {} },
    );

    expect(result.checked).toBe(1);
    expect(result.downloaded).toBe(2);
    expect(result.refreshed).toBe(1);
    expect(result.remaining).toBe(0);
    expect(result.failures).toHaveLength(0);
    expect(store.isDownloaded(store.imagePath("ABC123", 0))).toBe(true);
    expect(store.isDownloaded(store.imagePath("ABC123", 1))).toBe(true);
    expect(readFileSync(store.postsPath, "utf8")).toContain("fresh.jpg");
    expect(readFileSync(foreign, "utf8")).toBe("foreign repair stage");
    expect(readFileSync(store.imagePath("ABC123", 1))).toEqual(Buffer.from([1, 2, 3]));
    expect(statSync(store.imagePath("ABC123", 1)).mode & 0o777).toBe(0o666 & ~process.umask());
  });
});
