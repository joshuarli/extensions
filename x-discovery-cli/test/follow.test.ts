import { appendFileSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { lockArchiveFile } from "../../lib/archive-lock.ts";
import { markFollowed, setFollowState } from "../../x-discovery-core/src/ledger.ts";
import { recordFollowState, trackedAuthors } from "../src/store.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTempDir } from "../../lib/test/tmp.ts";
import type { XClient } from "../../x-client-core/src/client.ts";
import { followingFromMutation } from "../../x-client-core/src/follow.ts";
import { appendFinds, loadProject, readLedger, type FindRecord } from "../../x-discovery-core/src/index.ts";
import { followHandles } from "../src/follow.ts";

let directory: string;
let ledgerPath: string;

const record: FindRecord = {
  tweet_id: "1",
  author_id: "900",
  author_handle: "dave",
  source_url: "https://x.com/dave/status/1",
  topic_score: 5,
  links: [],
  note: "a film",
  discovered_at: "2026-11-25T00:00:00.000Z",
  status: "followed",
};

function lookup(following: boolean | undefined): unknown {
  return { data: { user: { result: {
    rest_id: "900",
    relationship_perspectives: following === undefined ? {} : { following },
  } } } };
}

function client(following: boolean | undefined): XClient {
  return {
    accountId: "172",
    feed: "home-for-you",
    operations: ["UserByScreenName"],
    request: vi.fn(async () => lookup(following)),
    follow: vi.fn(async () => ({ userId: "900", followed: true, verified: true, status: 200 })),
    homePage: vi.fn(async () => { throw new Error("unused"); }),
  };
}

beforeEach(() => {
  directory = makeTempDir("x-discovery-follow-");
  ledgerPath = join(directory, "finds.jsonl");
  appendFinds(ledgerPath, [record]);
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

describe("follow state", () => {
  it("follows when X says the account is not followed despite a stale ledger status", async () => {
    const fake = client(false);
    const result = await followHandles({
      handles: ["dave"],
      project: loadProject("movies"),
      ledgerPath,
      client: fake,
      signal: new AbortController().signal,
    });
    expect(result.followed).toEqual(["dave"]);
    expect(fake.follow).toHaveBeenCalledOnce();
    expect(readLedger(ledgerPath)[0]).toMatchObject({ status: "followed" });
  });

  it("skips an account X reports as already followed", async () => {
    const fake = client(true);
    const result = await followHandles({
      handles: ["dave"],
      project: loadProject("movies"),
      ledgerPath,
      client: fake,
      signal: new AbortController().signal,
    });
    expect(result.alreadyFollowing).toEqual(["dave"]);
    expect(fake.follow).not.toHaveBeenCalled();
  });

  it("trusts a tracked ledger when X reports no relationship", async () => {
    const fake = client(undefined);
    const result = await followHandles({
      handles: ["dave"],
      project: loadProject("movies"),
      ledgerPath,
      client: fake,
      signal: new AbortController().signal,
    });
    expect(result.alreadyFollowing).toEqual(["dave"]);
    expect(fake.follow).not.toHaveBeenCalled();
  });

  it("rechecks the profile after an unconfirmed follow", async () => {
    const fake = client(false);
    fake.request = vi.fn()
      .mockResolvedValueOnce(lookup(false))
      .mockResolvedValueOnce(lookup(true)) as XClient["request"];
    const result = await followHandles({
      handles: ["dave"],
      project: loadProject("movies"),
      ledgerPath,
      client: fake,
      signal: new AbortController().signal,
    });
    expect(result.followed).toEqual(["dave"]);
    expect(readLedger(ledgerPath)[0]).toMatchObject({ status: "followed" });
  });

  it("fails when X reports not following after the request", async () => {
    const fake = client(false);
    fake.follow = vi.fn(async () => ({ userId: "900", followed: true, verified: false, status: 200 }));
    const result = await followHandles({
      handles: ["dave"],
      project: loadProject("movies"),
      ledgerPath,
      client: fake,
      signal: new AbortController().signal,
    });
    expect(result.failures[0]).toContain("reported not following");
    expect(readLedger(ledgerPath)[0]).toMatchObject({ status: "seen" });
  });

  it("skips every handle in a dry run", async () => {
    const fake = client(false);
    const result = await followHandles({
      handles: ["dave"],
      project: loadProject("movies"),
      ledgerPath,
      client: fake,
      dryRun: true,
      signal: new AbortController().signal,
    });
    expect(result.skipped).toEqual(["dave"]);
    expect(fake.follow).not.toHaveBeenCalled();
    expect(readLedger(ledgerPath)[0]).toMatchObject({ status: "followed" });
  });

  it("reads confirmation from the follow response", () => {
    expect(followingFromMutation({ data: { user: { following: true } } })).toBe(true);
    expect(followingFromMutation({ data: { user: { following: false } } })).toBe(false);
    expect(followingFromMutation({})).toBeNull();
  });
});

describe("local discovery ledger", () => {
  it("matches the SDK bytes for mixed statuses, repeated posts and clearing timestamps", () => {
    const reference = join(directory, "reference.jsonl");
    const rows: FindRecord[] = [
      { ...record, tweet_id: "2", status: "seen", topic_score: 2.75, note: "映画" },
      { ...record, tweet_id: "3", status: "seen" },
      { ...record, tweet_id: "4", author_id: "901", followed_at: "earlier" },
    ];
    appendFinds(reference, [record, ...rows]);
    appendFinds(ledgerPath, rows);
    const at = "2026-11-26T00:00:00.000Z";
    expect(recordFollowState(ledgerPath, "900", at)).toBe(markFollowed(reference, ["900"], at));
    expect(readFileSync(ledgerPath)).toEqual(readFileSync(reference));
    expect([...trackedAuthors(ledgerPath)]).toEqual(["900", "901"]);
    const inode = statSync(ledgerPath).ino;
    expect(recordFollowState(ledgerPath, "900", "later")).toBe(0);
    expect(statSync(ledgerPath).ino).toBe(inode);
    expect(recordFollowState(ledgerPath, "900", null)).toBe(setFollowState(reference, ["900"], "seen"));
    expect(readFileSync(ledgerPath)).toEqual(readFileSync(reference));
    expect([...trackedAuthors(ledgerPath)]).toEqual(["901"]);
  });

  it.each([
    ["broken", "Corrupt"],
    [JSON.stringify({ ...record, followed_at: null }), "Invalid"],
  ])("refuses to rewrite a bad row %s", (line, problem) => {
    appendFileSync(ledgerPath, "\n" + line + "\n");
    const before = readFileSync(ledgerPath);
    const message = problem + " find record at line 3 of " + ledgerPath;
    expect(() => trackedAuthors(ledgerPath)).toThrow(message);
    expect(() => recordFollowState(ledgerPath, "900", null)).toThrow(message);
    expect(readFileSync(ledgerPath)).toEqual(before);
  });

  it("refuses a competing write and sees both posts after the SDK writer releases its lock", () => {
    const unlock = lockArchiveFile(ledgerPath + ".lock");
    try {
      expect(() => recordFollowState(ledgerPath, "900", null)).toThrow("Timed out waiting for the ledger lock at " + ledgerPath + ".lock.");
      expect(readLedger(ledgerPath)).toEqual([record]);
      appendFileSync(ledgerPath, JSON.stringify({ ...record, tweet_id: "2" }) + "\n");
    } finally {
      unlock();
    }
    expect(recordFollowState(ledgerPath, "900", null)).toBe(2);
    expect(readLedger(ledgerPath).map(row => row.status)).toEqual(["seen", "seen"]);
  }, 20_000);
});
