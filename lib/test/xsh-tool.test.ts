import { accessSync, chmodSync, constants, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runXshTool } from "../xsh-tool.ts";

let folder: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "xsh-tool-"));
});

afterEach(() => rmSync(folder, { recursive: true, force: true }));

function program(body: string): string {
  const path = join(folder, "tool");
  writeFileSync(path, "#!/bin/sh\n" + body);
  chmodSync(path, 0o755);
  return path;
}

describe("XSH tool process", () => {
  it.each(["x-profile/x-profile", "letterboxd/letterboxd"])("starts %s from this checkout", (path) => {
    expect(() => accessSync(join(import.meta.dirname, "../..", path), constants.X_OK)).not.toThrow();
  });

  it("passes the arguments through and returns the exit status", async () => {
    const seen = join(folder, "seen");
    expect(await runXshTool(program(`printf '%s|' "$@" >'${seen}'; exit 3\n`), ["alice", "--out=a b"])).toBe(3);
    expect(readFileSync(seen, "utf8")).toBe("alice|--out=a b|");
  });

  it("reports the signal that ended the tool", async () => {
    expect(await runXshTool(program("kill -TERM $$\n"), [])).toBe("SIGTERM");
  });

  it("forwards Ctrl-C and waits for the tool to finish", async () => {
    const ready = join(folder, "ready"), before = process.listenerCount("SIGINT");
    const run = runXshTool(program(`trap 'exit 130' INT\n: >'${ready}'\nwhile :; do sleep 0.05; done\n`), []);
    await vi.waitFor(() => accessSync(ready), { timeout: 5_000 });
    process.emit("SIGINT", "SIGINT");
    expect(await run).toBe(130);
    expect(process.listenerCount("SIGINT")).toBe(before);
  });

  it("fails when the tool cannot start", async () => {
    await expect(runXshTool(join(folder, "missing"), [])).rejects.toThrow("ENOENT");
  });
});
