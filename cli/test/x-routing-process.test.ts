import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../..");

function run(entry: string, args: readonly string[]) {
  const result = spawnSync(process.execPath, [resolve(root, entry), ...args], {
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
      const direct = run("x-archive-cli/src/cli.ts", args);
      expect(direct.status).toBe(0);
      expect(direct.stdout).not.toBe("");
      expect(run("cli/src/cli.ts", ["x", ...args])).toEqual(direct);
    }
  });

  it("dispatches discovery help and invalid arguments identically from all three entrypoints", () => {
    for (const args of [["--help"], ["not-a-command"]]) {
      const direct = run("x-discovery-cli/src/cli.ts", args);
      expect(direct.status).toBe(args[0] === "--help" ? 0 : 2);
      expect(run("x-archive-cli/src/cli.ts", ["discover", ...args])).toEqual(direct);
      expect(run("cli/src/cli.ts", ["x", "discover", ...args])).toEqual(direct);
    }
  });
});
