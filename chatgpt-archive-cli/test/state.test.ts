import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { knownAccountIds } from "../src/storage.ts";
import { createMemoryFs, knownAccountIds as reference } from "./fakes.ts";

function fsWith(folders: Record<string, string | null>) {
  const fs = createMemoryFs();
  for (const [folder, manifest] of Object.entries(folders)) {
    fs.dirs.add("/downloads/" + folder);
    if (manifest !== null) fs.files.set("/downloads/" + folder + "/manifest.json", manifest);
  }
  return fs;
}

describe("knownAccountIds", () => {
  it("returns the one saved account so the client can guard it", () => {
    const fs = fsWith({
      "chatgpt-acct-1": JSON.stringify({ accountId: "acct-1" }),
      "chatgpt-2026-11-22": null,
      "unrelated": null,
    });
    expect(reference(fs, "/downloads")).toEqual(["acct-1"]);
  });

  it("returns every saved account so the caller can skip the guard", () => {
    const fs = fsWith({
      "chatgpt-acct-1": JSON.stringify({ accountId: "acct-1" }),
      "chatgpt-acct-2": JSON.stringify({ accountId: "acct-2" }),
    });
    expect(reference(fs, "/downloads").sort()).toEqual(["acct-1", "acct-2"]);
  });

  it("fails loudly on an unreadable manifest", () => {
    const fs = fsWith({ "chatgpt-acct-1": "not json" });
    expect(() => reference(fs, "/downloads"))
      .toThrow("The archive manifest at /downloads/chatgpt-acct-1/manifest.json is unreadable.");
  });
});

describe("XSH account discovery", () => {
  it("reads only account directories and matches the saved manifest IDs", ({ onTestFinished }) => {
    const root = mkdtempSync(join(tmpdir(), "accounts-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    expect(knownAccountIds(join(root, "missing"))).toEqual([]);
    const folders = {
      "chatgpt-a": JSON.stringify({ accountId: "acct-1" }),
      "chatgpt-b": JSON.stringify({ accountId: "acct-1" }),
      "chatgpt-c": JSON.stringify({ accountId: "日本語", count: 1e20 }),
      "chatgpt-d": null,
      "chatgpt-e": "[]",
      "chatgpt-f": JSON.stringify({ accountId: 42 }),
      "chatgpt-2026-11-22": "bad",
      unrelated: "bad",
    };
    for (const [name, manifest] of Object.entries(folders)) {
      mkdirSync(join(root, name));
      if (manifest !== null) writeFileSync(join(root, name, "manifest.json"), manifest);
    }
    symlinkSync(join(root, "unrelated"), join(root, "chatgpt-link"), "dir");
    writeFileSync(join(root, "chatgpt-file"), "bad");
    expect(knownAccountIds(root)).toEqual(reference(fsWith(folders), "/downloads"));
  });

  it("refuses corrupt and non-object manifests even after one good account", ({ onTestFinished }) => {
    const root = mkdtempSync(join(tmpdir(), "accounts-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, "chatgpt-a"));
    writeFileSync(join(root, "chatgpt-a", "manifest.json"), JSON.stringify({ accountId: "acct-1" }));
    expect(knownAccountIds(root)).toEqual(["acct-1"]);
    mkdirSync(join(root, "chatgpt-b"));
    const manifest = join(root, "chatgpt-b", "manifest.json");
    for (const text of ["not json", "null", "123"]) {
      writeFileSync(manifest, text);
      expect(() => knownAccountIds(root)).toThrow("The archive manifest at " + manifest + " is unreadable.");
    }
  });
});
