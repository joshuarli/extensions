import { once } from "node:events";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

function bench(...args: string[]) {
  return spawnSync("xsh/run", ["scripts/bench.xsh", ...args], { encoding: "utf8" });
}

describe("performance entrypoint", () => {
  it("lists every workload with its tier, area and purpose", () => {
    const result = bench("--list");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("onefile-cli\tonefile-assemble");
    expect(result.stdout).toContain("x-archive\tx-export");
    expect(result.stdout).toContain("single-file-core@1.7.1");
  });

  it("rejects Full, unknown names, unknown areas and unknown flags", () => {
    for (const args of [["--tier=full"], ["--workload=missing"], ["--area=missing"], ["--bogus"]]) {
      const result = bench(...args);
      expect(result.status, args.join(" ")).toBe(2);
    }
  });

  it("rejects a selection where every workload is skipped", () => {
    expect(bench("--workload=small", "--skip=small").status).toBe(2);
    expect(bench("--dry-run", "--skip=small").status).toBe(0);
  });

  it("dry run prints commands and writes nothing", () => {
    mkdirSync(join(".work", "tmp"), { recursive: true });
    const cwd = mkdtempSync(join(".work", "tmp", "bench-dry-"));
    try {
      const result = spawnSync(resolve("xsh/run"), [resolve("scripts/bench.xsh"), "--dry-run", "--workload=x-export"], {
        encoding: "utf8", cwd, env: { ...process.env, BENCH_COMPARATOR_FILE: resolve("scripts/bench-comparator.json") },
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain("xsh/run scripts/workloads/x-export.xsh");
      expect(result.stdout).toContain("Full (manual only)");
      expect(readdirSync(cwd)).toEqual([]);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("round-trips all five X export samples without touching adjacent files", () => {
    mkdirSync(join(".work", "tmp"), { recursive: true });
    const dir = mkdtempSync(join(".work", "tmp", "bench-roundtrip-"));
    try {
      const output = join(dir, "samples.json");
      writeFileSync(join(dir, "keep"), "existing");
      const result = spawnSync("xsh/run", ["scripts/workloads/x-export.xsh", output], { encoding: "utf8" });
      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(join(dir, "keep"), "utf8")).toBe("existing");
      expect(readdirSync(dir).sort()).toEqual(["keep", "samples.json"]);
      expect(JSON.parse(readFileSync(output, "utf8"))).toEqual({
        name: "x-export", samples: Array(5).fill({ bytes: 974346, records: 500, work: 500 }),
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails preflight before running when the pinned comparator is absent", () => {
    const directory = mkdtempSync(join(".work", "tmp", "bench-test-"));
    const file = join(directory, "comparator.json");
    writeFileSync(file, JSON.stringify({ name: "single-file-core", version: "1.7.1", path: ".work/tmp/does-not-exist" }));
    const result = spawnSync("xsh/run", ["scripts/bench.xsh", "--tier=scenario", "--workload=upstream-compare", "--check"], {
      encoding: "utf8",
      env: { ...process.env, BENCH_COMPARATOR_FILE: file },
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Nothing ran");
  });
});

describe("paired CPU budgets", () => {
  it.each([
    ["regression", [1.2, 1.2, 1.2, 1.2, 1.2], 1],
    ["within", [1.2, 1.2, 1.2, 1.2, 1.7], 0],
    ["within", [1.1, 1.1, 1.1, 1.1, 1.1], 0],
    ["inconclusive", [0, 1, 1, 1, 1], 0],
  ] as const)("reports %s with candidate ratios %j", (verdict, ratios, status) => {
    mkdirSync(join(".work", "tmp"), { recursive: true });
    const dir = mkdtempSync(join(".work", "tmp", "bench-budget-"));
    const base = join(dir, "base.json");
    const candidate = join(dir, "candidate.json");
    writeFileSync(base, JSON.stringify(ratios.map(() => ({ cpuSeconds: 2, work: 2 }))));
    writeFileSync(candidate, JSON.stringify({ samples: ratios.map(cpuSeconds => ({ cpuSeconds, work: 1 })) }));
    const result = bench(`--budget=${base},${candidate}`);
    expect(result.status, result.stderr).toBe(status);
    expect(result.stdout).toContain(`Budget: ${verdict} `);
    expect(result.stdout).toContain(`"pairs":${ratios.filter(value => value > 0).length}`);
  });
});

it("cancels the active benchmark and never starts the next workload", async () => {
  const root = resolve(mkdtempSync(join(".work", "tmp", "bench-interrupt-")));
  const marker = join(root, "started");
  mkdirSync(join(root, "dist/extension-suite/inject/onefile"), { recursive: true });
  mkdirSync(join(root, "x-archive-core/test/fixtures"), { recursive: true });
  mkdirSync(join(root, "onefile-core/src/inject"), { recursive: true });
  mkdirSync(join(root, "extension-onefile/src/inject"), { recursive: true });
  mkdirSync(join(root, "xsh"));
  for (const file of ["x-archive-core/test/fixtures/conversation-page.html", "onefile-core/src/inject/capture.ts", "extension-onefile/src/inject/loader.ts", "dist/extension-suite/inject/onefile/capture.js", "dist/extension-suite/inject/onefile/loader.js"]) {
    writeFileSync(join(root, file), "");
  }
  writeFileSync(join(root, "xsh/run"), "#!/bin/sh\nif [ \"$1\" = scripts/workloads/x-export.xsh ]; then echo started > second; exit 1; fi\necho $$ > started\nexec sleep 30\n", { mode: 0o755 });
  const child = spawn(resolve("xsh/run"), [resolve("scripts/bench.xsh"), "--workload=onefile-assemble", "--workload=x-export"], {
    cwd: root, env: { ...process.env, BENCH_COMPARATOR_FILE: resolve("scripts/bench-comparator.json"), PATH: root + ":" + process.env["PATH"] },
  });
  const exit = once(child, "exit");
  try {
    await vi.waitFor(() => expect(existsSync(marker)).toBe(true), 4000);
    const pid = Number(readFileSync(marker, "utf8"));
    child.kill("SIGINT");
    expect(await exit).toEqual([null, "SIGINT"]);
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
    expect(existsSync(join(root, "second"))).toBe(false);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    rmSync(root, { recursive: true, force: true });
  }
});
