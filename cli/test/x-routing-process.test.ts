import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../..");

// Node 22 reports the experimental SQLite warning with the child PID.
// Keep that warning and all other diagnostics; only its nondeterministic PID differs.
function normalizedStderr(stderr: string): string {
  return stderr.replace(/^\(node:\d+\)(?= ExperimentalWarning: SQLite is an experimental feature and might change at any time\r?$)/gmu, "(node:PID)");
}

function run(entry: string, args: readonly string[]) {
  const result = spawnSync(process.execPath, [resolve(root, entry), ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 15_000,
  });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: normalizedStderr(result.stderr) };
}

describe("X CLI composition", () => {
  it("normalizes only the process ID on the known Node SQLite warning", () => {
    const warning = "(node:12345) ExperimentalWarning: SQLite is an experimental feature and might change at any time\n";
    const other = "(node:12345) ExperimentalWarning: another feature\nCLI failure: (node:12345)\n";
    expect(normalizedStderr(warning + other)).toBe(warning.replace("12345", "PID") + other);
  });

  it("keeps archive help and version identical through standalone x and dl x", () => {
    for (const args of [["--help"], ["--version"]]) {
      const direct = run("x-archive-cli/src/cli.ts", args);
      expect(direct.status).toBe(0);
      expect(direct.stdout).not.toBe("");
      expect(run("cli/src/cli.ts", ["x", ...args])).toEqual(direct);
    }
  });

  it("matches standalone archive usage and errors before starting a backend", () => {
    for (const args of [[], ["lists", "-h"], ["download", "--help"], ["download"], ["unknown", "-h"]]) {
      const direct = run("x-archive-cli/src/cli.ts", args);
      expect(direct.status).toBe(args[0] === "unknown" || args.length === 1 ? 2 : 0);
      expect(run("cli/src/cli.ts", ["x", ...args])).toEqual(direct);
    }
  }, 15_000);

  it("dispatches discovery help and invalid arguments identically from all three entrypoints", () => {
    for (const args of [["--help"], ["not-a-command"], ["not-a-command", "-h"]]) {
      const direct = run("x-discovery-cli/src/cli.ts", args);
      expect(direct.status).toBe(args[0] === "--help" ? 0 : 2);
      expect(run("x-archive-cli/src/cli.ts", ["discover", ...args])).toEqual(direct);
      expect(run("cli/src/cli.ts", ["x", "discover", ...args])).toEqual(direct);
    }
  }, 15_000);
});
