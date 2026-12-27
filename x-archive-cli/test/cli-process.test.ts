import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

function runProcess(args: readonly string[]) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", timeout: 30_000 });
}

describe("x archive CLI process boundary", () => {
  it("returns help, version and usage failures as distinct exit statuses", () => {
    const help = runProcess(["--help"]);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("x download self");

    const version = runProcess(["--version"]);
    expect(version.status).toBe(0);
    expect(version.stdout).toContain("x-archive-cli 0.1.0");

    for (const args of [["nope"], ["download"], ["download", "self", "--max-media-size=16TB"]]) {
      const bad = runProcess(args);
      expect(bad.status).toBe(2);
      expect(bad.stderr.length).toBeGreaterThan(0);
    }
  });

  it("reports an unreachable CDP endpoint as a failed run with exit status 1", () => {
    const failed = runProcess(["download", "self", "--backend=bctl", "--cdp-url=http://127.0.0.1:1", "--export-only", "--no-render"]);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("not reachable at http://127.0.0.1:1");
  });
});
