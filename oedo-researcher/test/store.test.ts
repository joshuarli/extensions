import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { InstagramRequestFailure } from "../../instagram-client-core/src/index.ts";
import { parkJob } from "../src/research.ts";
import { decodeRecord, JobSchema } from "../src/schema.ts";
import { ResearchStore } from "../src/store.ts";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function store(): ResearchStore {
  const root = mkdtempSync(join(tmpdir(), "oedo-store-"));
  roots.push(root);
  const created = new ResearchStore(root);
  created.init();
  return created;
}

describe("research store", () => {
  it("allows one active run at a time", () => {
    const target = store();
    const release = target.acquireLock();
    expect(() => target.acquireLock()).toThrow("Another oedo research run is active");
    release();
    const second = target.acquireLock();
    second();
  });

  it("writes a decodable parked job with an explicit state", () => {
    const target = store();
    parkJob(target, new InstagramRequestFailure("rate_limit", "slow down", "keyword.search"), 7);
    const job = decodeRecord(JobSchema, JSON.parse(readFileSync(target.jobPath, "utf8")), target.jobPath);
    expect(job.state).toBe("parked");
    expect(job.reason).toBe("rate_limit");
    expect(job.posts).toBe(7);
  });

  it("ignores a torn final record left by a killed run", async () => {
    const target = store();
    const post = {
      shortcode: "AAA111",
      mediaId: null,
      author: { id: "1", username: "dealer", fullName: null, isVerified: false },
      caption: null,
      hashtags: [],
      mentions: [],
      takenAt: null,
      likeCount: 0,
      commentCount: 0,
      postType: "photo" as const,
      images: [{ url: "https://example.test/a.jpg", width: 1, height: 1 }],
      sourceQuery: "oedo antique market",
    };
    writeFileSync(target.postsPath, JSON.stringify(post) + "\n" + JSON.stringify(post).slice(0, 40));
    expect((await target.loadPosts()).map((entry) => entry.shortcode)).toEqual(["AAA111"]);
  });

  it("collapses a replayed post to one record", async () => {
    const target = store();
    const post = {
      shortcode: "BBB222",
      mediaId: null,
      author: { id: "1", username: "dealer", fullName: null, isVerified: false },
      caption: "first",
      hashtags: [],
      mentions: [],
      takenAt: null,
      likeCount: 0,
      commentCount: 0,
      postType: "photo" as const,
      images: [{ url: "https://example.test/b.jpg", width: 1, height: 1 }],
      sourceQuery: "oedo antique market",
    };
    writeFileSync(target.postsPath, JSON.stringify(post) + "\n" + JSON.stringify({ ...post, caption: "second" }) + "\n");
    const posts = await target.loadPosts();
    expect(posts).toHaveLength(1);
    expect(posts[0]!.caption).toBe("second");
  });
});
