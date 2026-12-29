import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { help as notesHelp } from "../../apple-notes-cli/reference/args.ts";
import { help as onefileHelp } from "../../onefile-cli/reference/args.ts";
import { help as hnHelp } from "../../hackernews-archive-cli/test/reference.ts";
import { help as youtubeHelp } from "../../youtube-transcript-cli/test/reference.ts";
import { describe, expect, it, vi } from "vitest";
import { main } from "../src/main.ts";

describe("dl dispatcher", () => {
  it("lists commands on help", async () => {
    const output = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      expect(await main(["--help"])).toBe(0);
      const text = output.mock.calls.map((call) => String(call[0])).join("");
      expect(text).toContain("dl <command>");
      expect(text).toContain("youtube");
      expect(text).toContain("chatgpt");
      expect(text).toContain("archive a Hacker News discussion");
    } finally {
      output.mockRestore();
    }
  });

  it("rejects unknown commands", async () => {
    const output = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      expect(await main(["nope"])).toBe(2);
      expect(output.mock.calls.map((call) => String(call[0])).join("")).toContain('unknown command "nope"');
    } finally {
      output.mockRestore();
    }
  });
});

describe.each([
  ["hn", hnHelp, "hackernews-archive-cli"],
  ["youtube", youtubeHelp, "youtube-transcript-cli"],
])("native dl %s", (name, help, version) => {
  const run = (...args: string[]) => spawnSync(join(import.meta.dirname, "../../dl"), [name, ...args], { encoding: "utf8" });

  it("preserves help and version through the public launcher", () => {
    expect(run("--help")).toMatchObject({ status: 0, stdout: help, stderr: "" });
    expect(run("-v")).toMatchObject({ status: 0, stdout: `${version} 0.1.0\n`, stderr: "" });
  });

  it("rejects a foreign URL before any request", () => {
    expect(run("https://example.org/item?id=7")).toMatchObject({ status: 2, stdout: "", stderr: expect.stringMatching(/^Expected /u) });
  });
});

it("preserves Onefile help and rejects invalid save options before opening a browser", () => {
  const run = (...args: string[]) => spawnSync(join(import.meta.dirname, "../../dl"), ["onefile", ...args], { encoding: "utf8" });
  expect(run("--help")).toMatchObject({ status: 0, stdout: onefileHelp, stderr: "" });
  expect(run("--version")).toMatchObject({ status: 0, stdout: "onefile 0.1.0\n", stderr: "" });
  for (const args of [[], ["file:///a"], ["https://example.com", "--out"], ["https://example.com", "--backend=invalid"]]) {
    expect(run("save", ...args)).toMatchObject({ status: 2, stdout: "", stderr: expect.stringContaining("Try onefile --help.") });
  }
});

it("preserves the Apple Notes help and examples through the launcher", () => {
  const result = spawnSync(join(import.meta.dirname, "../../dl"), ["apple-notes", "--help"], { encoding: "utf8" });
  expect(result).toMatchObject({ status: 0, stdout: notesHelp, stderr: "" });
});
