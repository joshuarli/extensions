import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../..");

function run(entry: string, args: readonly string[]) {
  const result = spawnSync(resolve(root, "xsh/run"), [resolve(root, entry), ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 15_000,
  });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function runDl(args: readonly string[]) {
  const result = spawnSync(resolve(root, "dl"), args, {
    cwd: root,
    encoding: "utf8",
    timeout: 15_000,
  });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("X CLI composition", () => {
  it("keeps archive help and version identical through standalone x and dl x", () => {
    for (const args of [["--help"], ["--version"]]) {
      const direct = run("x-archive/main.xsh", args);
      expect(direct.status).toBe(0);
      expect(direct.stdout).not.toBe("");
      expect(runDl(["x", ...args])).toEqual(direct);
    }
  });

  it("matches standalone archive usage and errors before starting a backend", () => {
    for (const args of [[], ["lists", "-h"], ["download", "--help"], ["download"], ["unknown", "-h"]]) {
      const direct = run("x-archive/main.xsh", args);
      expect(direct.status).toBe(args[0] === "unknown" || args.length === 1 ? 2 : 0);
      expect(runDl(["x", ...args])).toEqual(direct);
    }
  }, 15_000);

  it("dispatches discovery help and invalid arguments identically from both entrypoints", () => {
    for (const args of [["--help"], ["not-a-command"], ["not-a-command", "-h"]]) {
      const direct = run("x-discovery/main.xsh", args);
      expect(direct.status).toBe(args[0] === "--help" ? 0 : 2);
      expect(runDl(["x", "discover", ...args])).toEqual(direct);
    }
  }, 15_000);
});
