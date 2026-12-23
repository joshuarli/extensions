import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

const cli = join(import.meta.dirname, "..", "..", "cli", "src", "cli.ts"),
  onMac = process.platform === "darwin";

describe("dl apple-notes as a process", () => {
  it("names the command and its help for a wrong option", () => {
    const { status, stderr } = spawnSync(process.execPath, [cli, "apple-notes", "--nope"], { encoding: "utf8" });
    expect(status).toBe(2);
    expect(stderr).toContain("dl apple-notes: Unknown option: --nope\nSee: dl apple-notes --help");
  }, 60_000);

  it.skipIf(!onMac)("treats an unusable server address as a wrong option", () => {
    const { status, stderr } = spawnSync(process.execPath, [cli, "apple-notes", "--server", "nope", "--token-file", cli], { encoding: "utf8" });
    expect(status).toBe(2);
    expect(stderr).toContain("full address");
  }, 60_000);

  it.skipIf(!onMac)("ends by the signal when it is interrupted while Notes is read", async () => {
    const root = mkdtempSync(join(tmpdir(), "apple-notes-test-")),
      started = join(root, "started");
    try {
      writeFileSync(join(root, "osascript"), `#!/bin/sh\n: > '${started}'\nexec sleep 30\n`, { mode: 0o755 });
      const child = spawn(process.execPath, [cli, "apple-notes", "--list"], {
          env: { ...process.env, PATH: root + ":" + process.env["PATH"] },
          stdio: "ignore",
        }),
        exit = once(child, "exit");
      await vi.waitFor(() => expect(existsSync(started)).toBe(true), 45_000);
      child.kill("SIGINT");
      expect(await exit).toEqual([null, "SIGINT"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});
