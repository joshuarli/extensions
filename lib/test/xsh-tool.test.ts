import { accessSync, chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runXshTool } from "../xsh-tool.ts";

const checkout = join(import.meta.dirname, "../..");
let folder: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "xsh-tool-"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

function runtime(body: string): void {
  const path = join(folder, "xsh");
  writeFileSync(path, "#!/bin/sh\n" + body);
  chmodSync(path, 0o755);
  vi.stubEnv("DL_XSH", path);
}

describe("XSH tool process", () => {
  it.each(["x-profile", "letterboxd", "instagram"])("finds %s in this checkout", (tool) => {
    expect(() => accessSync(join(checkout, tool, "main.xsh"))).not.toThrow();
  });

  it("passes the script and arguments to the runtime and returns the exit status", async () => {
    const seen = join(folder, "seen");
    runtime(`printf '%s|' "$@" >'${seen}'; exit 3\n`);
    expect(await runXshTool("letterboxd/main.xsh", ["alice", "--out=a b"])).toBe(3);
    expect(readFileSync(seen, "utf8")).toBe(`${checkout}/letterboxd/main.xsh|--|alice|--out=a b|`);
  });

  it("reports the signal that ended the tool", async () => {
    runtime("kill -TERM $$\n");
    expect(await runXshTool("letterboxd/main.xsh", [])).toBe("SIGTERM");
  });

  it("forwards Ctrl-C and waits for the tool to finish", async () => {
    const ready = join(folder, "ready"), before = process.listenerCount("SIGINT");
    runtime(`trap 'exit 130' INT\n: >'${ready}'\nwhile :; do sleep 0.05; done\n`);
    const run = runXshTool("letterboxd/main.xsh", []);
    await vi.waitFor(() => accessSync(ready), { timeout: 5_000 });
    process.emit("SIGINT", "SIGINT");
    expect(await run).toBe(130);
    expect(process.listenerCount("SIGINT")).toBe(before);
  });

  it("fails when the runtime is missing", async () => {
    vi.stubEnv("DL_XSH", join(folder, "missing"));
    expect(await runXshTool("letterboxd/main.xsh", [])).toBeGreaterThan(0);
  });
});
