import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, type PathLike } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTempDir } from "../../lib/test/tmp.ts";
import { appendFinds, markFollowed, readLedger, type FindRecord } from "../src/ledger.ts";

const observation = vi.hoisted(() => ({
  destination: null as string | null, stage: null as string | null,
  failRename: false, events: [] as string[],
}));

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    fsyncSync(descriptor: number) {
      if (observation.destination !== null) {
        observation.events.push(fs.fstatSync(descriptor).isDirectory() ? "directory-sync" : "file-sync");
      }
      fs.fsyncSync(descriptor);
    },
    renameSync(from: PathLike, to: PathLike) {
      if (String(to) === observation.destination) {
        observation.stage = String(from);
        observation.events.push("rename");
        if (observation.failRename) {
          throw Object.assign(new Error("fixture rename refusal"), { code: "EIO" });
        }
      }
      fs.renameSync(from, to);
    },
  };
});

let directory: string;
let path: string;

function record(id: string): FindRecord {
  return {
    tweet_id: id, author_id: "900", author_handle: "fixture",
    source_url: "https://example.invalid/fixture/" + id, topic_score: 4, links: [],
    note: "fixture", discovered_at: "2026-11-25T00:00:00.000Z", status: "seen",
  };
}

beforeEach(() => {
  directory = makeTempDir("ledger-publication-");
  path = join(directory, "finds.jsonl");
  observation.destination = path;
  observation.stage = null;
  observation.failRename = false;
  observation.events.length = 0;
});

afterEach(() => {
  observation.destination = null;
  rmSync(directory, { recursive: true, force: true });
});

describe("ledger file publication", () => {
  it("syncs staged bytes before replacing the ledger, keeping mode and unrelated staging", () => {
    const foreign = path + ".tmp";
    writeFileSync(foreign, "other writer's staging bytes");
    appendFinds(path, [record("1")]);
    observation.events.length = 0;
    expect(markFollowed(path, ["900"])).toBe(1);
    expect(readLedger(path)[0]).toMatchObject({ status: "followed" });
    expect(statSync(path).mode & 0o777).toBe(0o644 & ~process.umask());
    expect(readFileSync(foreign, "utf8")).toBe("other writer's staging bytes");
    expect(readdirSync(directory).sort()).toEqual(["finds.jsonl", "finds.jsonl.lock", "finds.jsonl.tmp"]);
    expect(observation.events.slice(0, 2)).toEqual(["file-sync", "rename"]);
  });

  it("keeps the previous ledger and removes its own staging on a publication failure", () => {
    appendFinds(path, [record("1")]);
    const before = readFileSync(path, "utf8");
    observation.failRename = true;
    observation.stage = null;
    expect(() => appendFinds(path, [record("2")])).toThrow("fixture rename refusal");
    expect(readFileSync(path, "utf8")).toBe(before);
    expect(observation.stage).not.toBeNull();
    expect(existsSync(observation.stage!)).toBe(false);
    expect(readdirSync(directory).sort()).toEqual(["finds.jsonl", "finds.jsonl.lock"]);
  });
});
