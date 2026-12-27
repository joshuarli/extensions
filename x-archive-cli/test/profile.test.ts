import { accessSync, chmodSync, constants, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { archiveProfiles, profileArchiver } from "../src/profile.ts";

let folder: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "x-profile-boundary-"));
});

afterEach(() => rmSync(folder, { recursive: true, force: true }));

function program(body: string): string {
  const path = join(folder, "archiver");
  writeFileSync(path, "#!/bin/sh\n" + body);
  chmodSync(path, 0o755);
  return path;
}

describe("profile archiver process", () => {
  it("names an executable in this checkout", () => {
    expect(() => accessSync(profileArchiver, constants.X_OK)).not.toThrow();
  });

  it("passes the arguments through and returns the exit status", async () => {
    const seen = join(folder, "seen");
    expect(await archiveProfiles(["alice", "--out=a b"], program(`printf '%s|' "$@" >'${seen}'; exit 3\n`))).toBe(3);
    expect(readFileSync(seen, "utf8")).toBe("alice|--out=a b|");
  });

  it("reports the signal that ended the archiver", async () => {
    expect(await archiveProfiles([], program("kill -TERM $$\n"))).toBe("SIGTERM");
  });

  it("forwards Ctrl-C and waits for the archiver to finish", async () => {
    const ready = join(folder, "ready"), before = process.listenerCount("SIGINT");
    const run = archiveProfiles([], program(`trap 'exit 130' INT\n: >'${ready}'\nwhile :; do sleep 0.05; done\n`));
    await vi.waitFor(() => accessSync(ready), { timeout: 5_000 });
    process.emit("SIGINT", "SIGINT");
    expect(await run).toBe(130);
    expect(process.listenerCount("SIGINT")).toBe(before);
  });

  it("fails when the archiver cannot start", async () => {
    await expect(archiveProfiles([], join(folder, "missing"))).rejects.toThrow("ENOENT");
  });
});
