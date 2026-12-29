import { afterEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { decodeCommand } from "../src/args.ts";
import { nativeOptions, parseArgs as reference, USAGE, UsageError, type Command } from "./args.ts";

function parseArgs(argv: readonly string[]): Command {
  const raw = nativeOptions(argv);
  if (raw.trim() === '{"kind":"help"}') return { kind: "help" };
  if (raw.trim() === '{"kind":"version"}') return { kind: "version" };
  return decodeCommand(raw);
}

function outcome(parse: typeof reference, argv: string[]) {
  try { return parse(argv); }
  catch (error) {
    if (!(error instanceof UsageError)) throw error;
    return { error: error.message };
  }
}

const dl = join(import.meta.dirname, "../../dl");

it("keeps discovery help, option precedence, handle order and diagnostics", () => {
  vi.stubEnv("X_DISCOVERY_CDP_URL", "http://127.0.0.1:1");
  for (const argv of [
    [], ["--version"], ["track", "--help"], ["nope", "-h"], ["observe", "--session=a=b"],
    ["bootstrap", "--", "first", "second"], ["report", "--feed", "invalid"], ["track", "--ledger=a=b"],
    ["derive", "--check-links", "--check-links"], ["collect", "--max-pages=1e2", "--feed=home-following"],
    ["collect", "--max-pages=1.5"], ["collect", "--out", "--dry-run"], ["enrich", "--handles= @a, ,b,a "],
    ["follow", "--handles", "a,b", "--dry-run", "--backend=bctl", "--project", "odd", "--out=日本語"],
  ]) {
    expect(outcome(parseArgs, argv), argv.join(" ")).toEqual(outcome(reference, argv));
  }
  for (const command of ["collect", "report", "observe", "enrich", "follow"]) {
    const result = spawnSync(dl, ["x", "discover", command, "--help"], { encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe(USAGE);
  }
});

it("reports invalid flags through dl before starting a live operation", () => {
  for (const argv of [["collect", "--max-pages=0"], ["enrich", "--feed=bad"], ["follow", "--dry-run=yes"], ["track", "one", "two"]]) {
    const result = spawnSync(dl, ["x", "discover", ...argv], { encoding: "utf8", timeout: 10000 });
    expect(result.status, result.stderr).toBe(2);
    expect(result.stdout).toBe("");
    expect({ error: result.stderr.replace(/\n$/u, "") }).toEqual(outcome(reference, argv));
  }
});

afterEach(() => vi.unstubAllEnvs());

describe("parseArgs", () => {
  it("defaults collect to Helium, home-for-you, 20 pages and the data directory", () => {
    const command = parseArgs(["collect"]);
    expect(command.kind).toBe("collect");
    if (command.kind !== "collect") throw new Error("expected collect");
    expect(command.args.cdpUrl).toBe("http://127.0.0.1:9222");
    expect(command.args.feed).toBe("home-for-you");
    expect(command.args.maxPages).toBe(20);
    expect(command.args.outDir.endsWith("/x/discovery/movies")).toBe(true);
  });

  it("prefers an explicit output over the discovery override and shared root", () => {
    vi.stubEnv("X_DISCOVERY_OUT", undefined);
    vi.stubEnv("DL_ROOT", "/shared");
    expect(parseArgs(["collect"])).toMatchObject({ args: { outDir: "/shared/x/discovery/movies" } });
    vi.stubEnv("X_DISCOVERY_OUT", "/discovery");
    expect(parseArgs(["collect", "--project", "other"])).toMatchObject({ args: { outDir: "/discovery" } });
    expect(parseArgs(["collect", "--out", "/explicit"])).toMatchObject({ args: { outDir: "/explicit" } });
  });

  it("accepts explicit options and the link check flag", () => {
    const command = parseArgs(["derive", "--out", "/tmp/discovery", "--check-links"]);
    expect(command.kind).toBe("derive");
    if (command.kind !== "derive") throw new Error("expected derive");
    expect(command.args.outDir).toBe("/tmp/discovery");
    expect(command.args.checkLinks).toBe(true);
  });

  it("rejects unknown commands, feeds and page limits", () => {
    expect(() => parseArgs(["nope"])).toThrow(UsageError);
    expect(() => parseArgs(["collect", "--feed=search"])).toThrow("--feed");
    expect(() => parseArgs(["collect", "--max-pages=0"])).toThrow("positive integer");
  });

  it("serves help and version without a browser", () => {
    expect(parseArgs(["--help"])).toEqual({ kind: "help" });
    expect(parseArgs(["-v"])).toEqual({ kind: "version" });
  });
});
