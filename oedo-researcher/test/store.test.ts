import { mkdtempSync, readFileSync, rmSync } from "node:fs";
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
});
