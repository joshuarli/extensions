import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/main.ts";

const mocks = vi.hoisted(() => ({
  archiveProfiles: vi.fn(),
  downloadSelf: vi.fn(),
  social: vi.fn(),
  session: vi.fn(),
}));

vi.mock("../src/run.ts", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/run.ts")>(),
  downloadSelf: mocks.downloadSelf,
}));
vi.mock("../src/profile.ts", () => ({ archiveProfiles: mocks.archiveProfiles }));
vi.mock("../src/social.ts", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/social.ts")>(),
  downloadSocialLists: mocks.social,
}));
vi.mock("../src/deps.ts", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/deps.ts")>(),
  readBrowserSession: mocks.session,
}));

const summary = (label: string, failures: string[] = []) => ({
  folder: label,
  jsonFile: "posts.json",
  posts: 1,
  mediaTotal: 0,
  mediaDownloaded: 0,
  mediaFailed: 0,
  mediaSkipped: 0,
  archiveHtml: null,
  failures,
  collectionReason: "complete",
});

let stdout: ReturnType<typeof vi.spyOn>;
let stderr: ReturnType<typeof vi.spyOn>;

function written(spy: ReturnType<typeof vi.spyOn>): string {
  return spy.mock.calls.map((call: unknown[]) => String(call[0])).join("");
}

beforeEach(() => {
  mocks.archiveProfiles.mockReset().mockResolvedValue(0);
  mocks.downloadSelf.mockReset();
  mocks.social.mockReset();
  mocks.session.mockReset().mockResolvedValue({ userId: "42", cookies: [] });
  stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
  stdout.mockRestore();
  stderr.mockRestore();
});

const flags = ["--backend=helium", "--cdp-url=http://127.0.0.1:1"];

describe("x archive CLI orchestration", () => {
  it("runs targets in order, handing neighbouring profiles to one x-profile run", async () => {
    const order: string[] = [];
    mocks.archiveProfiles.mockImplementation(async (args: readonly string[]) => {
      order.push(args.join(" "));
      return 0;
    });
    mocks.downloadSelf.mockImplementation(async () => {
      order.push("self");
      return [summary("bookmarks")];
    });

    expect(await main(["download", "alice", "@bob", "self", "carol", "--no-render", ...flags])).toBe(0);
    const passed = "--no-render --backend=helium --cdp-url=http://127.0.0.1:1";
    expect(order).toEqual([`alice @bob ${passed}`, "self", `carol ${passed}`]);
    expect(written(stderr)).toContain("[3/4] self\nself → bookmarks/posts.json · 1 posts");
  });

  it("reports non-fatal failures from self after the later profiles and exits 1", async () => {
    mocks.downloadSelf.mockResolvedValue([summary("bookmarks", ["Rendering failed: disk full"])]);

    expect(await main(["download", "self", "alice", ...flags])).toBe(1);
    expect(mocks.archiveProfiles).toHaveBeenCalledOnce();
    expect(written(stderr)).toContain("x completed with failures:\n  Rendering failed: disk full");
  });

  it("stops at a failed target with its status and never starts a later one", async () => {
    mocks.archiveProfiles.mockResolvedValue(3);
    expect(await main(["download", "alice", "self", ...flags])).toBe(3);
    expect(mocks.downloadSelf).not.toHaveBeenCalled();

    mocks.archiveProfiles.mockClear();
    mocks.downloadSelf.mockRejectedValue(new Error("bad archive"));
    expect(await main(["download", "self", "alice", ...flags])).toBe(1);
    expect(written(stderr)).toContain("x download failed: bad archive");
    expect(mocks.archiveProfiles).not.toHaveBeenCalled();
  });

  it("ends by the signal that ended the archiver", async () => {
    const kill = vi.spyOn(process, "kill").mockReturnValue(true);
    mocks.archiveProfiles.mockResolvedValue("SIGTERM");
    void main(["download", "alice", "self", ...flags]);
    await vi.waitFor(() => expect(kill).toHaveBeenCalledWith(process.pid, "SIGTERM"));
    expect(mocks.downloadSelf).not.toHaveBeenCalled();
    kill.mockRestore();
  });

  it("prints the saved list counts for x lists", async () => {
    mocks.social.mockResolvedValue({
      folder: "social-2026-11-25", following: 2, followers: 3,
      reason: "Following:complete, Followers:complete",
    });

    expect(await main(["lists", ...flags])).toBe(0);
    expect(written(stdout)).toBe(
      "social-2026-11-25/following.json 2 users · followers.json 3 users · Following:complete, Followers:complete\n",
    );
  });

  it("reports a failed x lists run without exposing a stack trace", async () => {
    mocks.social.mockRejectedValue(new Error("no signed-in session"));

    expect(await main(["lists", ...flags])).toBe(1);
    expect(written(stderr)).toContain("x lists failed: no signed-in session");
  });
});
