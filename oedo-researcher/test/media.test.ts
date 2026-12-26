import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { InstagramClient } from "../../instagram-client-core/src/index.ts";
import { downloadPostImages } from "../src/media.ts";
import { ResearchStore } from "../src/store.ts";
import type { ResearchPost } from "../src/types.ts";

const post: ResearchPost = {
  shortcode: "ABC123", mediaId: "1",
  author: { id: "1", username: "shop", fullName: "Shop", isVerified: false },
  caption: null, hashtags: [], mentions: [], takenAt: null,
  likeCount: 0, commentCount: 0, postType: "photo",
  images: [{ url: "https://fixture.example/image.jpg", width: 10, height: 10 }],
  sourceQuery: "fixture",
};

it("does not consume another image writer's stage on a failed fetch or successful publication", async () => {
  const root = mkdtempSync(join(tmpdir(), "oedo-media-publication-"));
  try {
    const store = new ResearchStore(root);
    store.init();
    const target = store.imagePath(post.shortcode, 0), foreign = target + ".part";
    writeFileSync(foreign, "other image stage");
    const deps = { store, signal: new AbortController().signal, maxBytes: 0, maxImagesPerPost: 1, onImage: () => {} };
    const failed = { mediaBytes: async () => { throw new Error("synthetic offline failure"); } } as unknown as InstagramClient;
    expect(await downloadPostImages(post, { ...deps, client: failed })).toEqual({ downloaded: 0, skipped: 0, failed: 1 });
    expect(readFileSync(foreign, "utf8")).toBe("other image stage");
    const bytes = new Uint8Array([9, 0, 255, 1, 9]).subarray(1, 4),
      successful = { mediaBytes: async () => bytes } as unknown as InstagramClient;
    expect(await downloadPostImages(post, { ...deps, client: successful })).toEqual({ downloaded: 1, skipped: 0, failed: 0 });
    expect([...readFileSync(target)]).toEqual([...bytes]);
    expect(statSync(target).mode & 0o777).toBe(0o666 & ~process.umask());
    expect(readFileSync(foreign, "utf8")).toBe("other image stage");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
