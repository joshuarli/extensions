import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";
import { help as notesHelp } from "../../apple-notes-cli/reference/args.ts";
import { help as onefileHelp } from "../../onefile-cli/reference/args.ts";
import { help as hnHelp } from "../../hackernews-archive-cli/test/reference.ts";
import { help as youtubeHelp } from "../../youtube-transcript-cli/test/reference.ts";
import { describe, expect, it, vi } from "vitest";
const launcher = join(import.meta.dirname, "../../dl");

describe("dl dispatcher", () => {
  it("lists commands through the native installation link", () => {
    const dir = mkdtempSync(join(tmpdir(), "dl-link-"));
    try {
      for (const [name, entry] of [["native", launcher]] as const) {
        const link = join(dir, name);
        symlinkSync(entry, link);
        const result = spawnSync(link, ["--help"], { cwd: dir, encoding: "utf8" });
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toContain("dl <command>");
        expect(result.stdout).toContain("youtube");
        expect(result.stdout).toContain("chatgpt");
        expect(result.stdout).toContain("archive a Hacker News discussion");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects unknown commands", () => {
    const result = spawnSync(launcher, ["nope"], { encoding: "utf8" });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('unknown command "nope"');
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

describe("Onefile launcher", () => {
  const run = (...args: string[]) => spawnSync(join(import.meta.dirname, "../../dl"), ["onefile", ...args], { encoding: "utf8" });

  it("preserves help", () => {
    expect(run("--help")).toMatchObject({ status: 0, stdout: onefileHelp, stderr: "" });
  });

  it("prints the version", () => {
    expect(run("--version")).toMatchObject({ status: 0, stdout: "onefile 0.1.0\n", stderr: "" });
  });

  it.each([[], ["file:///a"], ["https://example.com", "--out"], ["https://example.com", "--backend=invalid"]])("rejects invalid save options before opening a browser %#", (...args) => {
    expect(run("save", ...args)).toMatchObject({ status: 2, stdout: "", stderr: expect.stringContaining("Try onefile --help.") });
  });
});

it.each(["SIGINT", "SIGTERM"] as const)("stops Onefile and its blocked driver on %s", async signal => {
  const dir = mkdtempSync(join(tmpdir(), "onefile-stop-"));
  const started = join(dir, "started");
  writeFileSync(join(dir, "shadowdriver-tab"), "#!/bin/sh\necho $$ > \"$STARTED\"\nexec sleep 30\n", { mode: 0o755 });
  const child = spawn(join(import.meta.dirname, "../../dl"), ["onefile", "save", "https://example.org", "--out", dir], {
    env: { ...process.env, STARTED: started, PATH: dir + ":" + process.env["PATH"] },
  });
  let stderr = "";
  child.stderr.on("data", chunk => { stderr += String(chunk); });
  const exit = once(child, "exit");
  try {
    await vi.waitFor(() => expect(existsSync(started)).toBe(true), 10_000);
    const pid = Number(readFileSync(started, "utf8"));
    child.kill(signal);
    expect(await exit).toEqual([null, signal]);
    expect(stderr).toContain("Complete archives are kept");
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
    expect(readdirSync(dir).sort()).toEqual(["shadowdriver-tab", "started"]);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("preserves the Apple Notes help and examples through the launcher", () => {
  const result = spawnSync(join(import.meta.dirname, "../../dl"), ["apple-notes", "--help"], { encoding: "utf8" });
  expect(result).toMatchObject({ status: 0, stdout: notesHelp, stderr: "" });
});
