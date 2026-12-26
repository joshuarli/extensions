import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { connect, followingPage, close } = vi.hoisted(() => ({
  connect: vi.fn(), followingPage: vi.fn(), close: vi.fn(),
}));
vi.mock("../../instagram-client-core/src/index.ts", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../instagram-client-core/src/index.ts")>(),
  connectInstagram: connect,
}));

import { main } from "../src/main.ts";

let root: string;
let out: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ig-command-contract-"));
  out = join(root, "archive");
  followingPage.mockReset().mockResolvedValue({ users: [{ username: "fixture" }], cursor: null });
  close.mockReset().mockResolvedValue(undefined);
  connect.mockReset().mockResolvedValue({ accountId: "fixture-account", followingPage, close });
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

describe("Instagram CLI command admission", () => {
  it.each([
    { args: ["follow", "@fixture"], error: 'Unknown command "follow"' },
    { args: ["get-post", "fixture"], error: 'Unknown command "get-post"' },
    { args: ["following", "--refresh"], error: "Unknown option: --refresh" },
    { args: ["build", "--dry-run"], error: "Unknown option: --dry-run" },
  ])("refuses $args before storage or a browser connection", async ({ args, error }) => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const status = await main([...args, "--out", out]);
    expect({ status, connections: connect.mock.calls.length, wroteArchive: existsSync(out) })
      .toEqual({ status: 2, connections: 0, wroteArchive: false });
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining(error));
  });

  it("still requests the following list with the working command", async () => {
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    expect(await main(["following", "--out", out])).toBe(0);
    expect(connect).toHaveBeenCalledOnce();
    expect(followingPage).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(stdout).toHaveBeenCalledWith("fixture\n");
    expect(existsSync(out)).toBe(false);
  });
});
