import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTempDir } from "../../lib/test/tmp.ts";
import { appendFinds, readLedger, type FindRecord } from "../../x-discovery-core/src/ledger.ts";
import type { XClient } from "../../x-client-core/src/client.ts";

const { connect, unexpected } = vi.hoisted(() => ({
  connect: vi.fn(),
  unexpected: vi.fn(() => { throw new Error("unexpected command boundary"); }),
}));
vi.mock("../../x-client-core/src/client.ts", () => ({ connectX: connect }));
vi.mock("../../lib/x-session.ts", () => ({ readBrowserSession: unexpected }));
vi.mock("../src/run.ts", () => ({
  bootstrapCandidates: unexpected, buildReport: unexpected, collectFeed: unexpected,
  deriveFindings: unexpected, trackFinds: unexpected,
}));
vi.mock("../src/observe.ts", () => ({ observeOperation: unexpected }));
vi.mock("../src/enrich.ts", () => ({ enrichCandidates: unexpected }));

import { main } from "../src/main.ts";

let directory: string;
let ledgerPath: string;
const records: FindRecord[] = ["dave", "erin"].map((handle, index) => ({
  tweet_id: String(index + 1), author_id: String(900 + index), author_handle: handle,
  source_url: "https://x.com/" + handle + "/status/" + (index + 1), topic_score: 5,
  links: [], note: "fixture", discovered_at: "2026-11-25T00:00:00.000Z", status: "seen" as const,
}));

beforeEach(() => {
  directory = makeTempDir("x-discover-exit-");
  ledgerPath = join(directory, "finds.jsonl");
  appendFinds(ledgerPath, records);
  connect.mockReset();
  unexpected.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(directory, { recursive: true, force: true });
});

function client(failed: readonly string[]): XClient {
  return {
    accountId: "172", feed: "home-for-you", operations: ["UserByScreenName"],
    request: vi.fn(async (_operation: string, vars: Record<string, unknown>) => ({
      data: { user: { result: {
        rest_id: vars["screen_name"] === "dave" ? "900" : "901",
        relationship_perspectives: { following: false },
      } } },
    })),
    follow: vi.fn(async (userId: string) => ({
      userId, followed: true, verified: !failed.includes(userId), status: 200,
    })),
    homePage: unexpected,
  };
}

describe("discovery follow CLI exit status", () => {
  it.each([
    { failed: ["900", "901"], expected: 1, followed: [], failures: 2 },
    { failed: ["901"], expected: 1, followed: ["dave"], failures: 1 },
    { failed: [], expected: 0, followed: ["dave", "erin"], failures: 0 },
  ])("reports $failures failed handles and exits $expected", async ({ failed, expected, followed, failures }) => {
    const fake = client(failed);
    connect.mockResolvedValueOnce(fake);
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    expect(await main(["follow", "--handles=dave,erin", "--ledger", ledgerPath, "--out", directory])).toBe(expected);
    expect(stdout).toHaveBeenCalledWith("followed=" + followed.join(",") + " already= dry= failures=" + failures + "\n");
    if (failures > 0) expect(stderr).toHaveBeenCalledWith(expect.stringContaining("reported not following"));
    expect(fake.follow).toHaveBeenCalledTimes(2);
    expect(readLedger(ledgerPath).filter((record) => record.status === "followed").map((record) => record.author_handle)).toEqual(followed);
    expect(unexpected).not.toHaveBeenCalled();
  });

  it("returns success for a dry run without making a follow request", async () => {
    const fake = client([]);
    connect.mockResolvedValueOnce(fake);
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    expect(await main(["follow", "--handles=dave,erin", "--dry-run", "--ledger", ledgerPath, "--out", directory])).toBe(0);
    expect(stdout).toHaveBeenCalledWith("followed= already= dry=dave,erin failures=0\n");
    expect(fake.follow).not.toHaveBeenCalled();
    expect(readLedger(ledgerPath).map((record) => record.status)).toEqual(["seen", "seen"]);
    expect(unexpected).not.toHaveBeenCalled();
  });
});
