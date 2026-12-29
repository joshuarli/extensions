import { spawnSync } from "node:child_process";
import { parseArgs as reference, USAGE as referenceUsage } from "./reference.ts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs, usage, UsageError } from "../src/args.ts";

afterEach(() => vi.unstubAllEnvs());

describe("chatgpt-archive arguments", () => {
  it("matches both host commands for relative roots and missing environment defaults", () => {
    vi.stubEnv("XDG_CACHE_HOME", process.env["XDG_CACHE_HOME"] || join(homedir(), ".cache"));
    for (const [root, home] of [["./data/../shared", undefined], ["", ""], [undefined, undefined]]) {
      vi.stubEnv("DL_ROOT", root);
      vi.stubEnv("HOME", home);
      for (const override of ["./archive/../local", "", undefined]) {
        vi.stubEnv("CHATGPT_ARCHIVE_DOWNLOADS", override);
        for (const command of ["download", "dedup"]) {
          expect(parseArgs([command])).toEqual(reference([command]));
        }
      }
    }
  });

  it("returns help and version commands", () => {
    expect(parseArgs([])).toEqual({ kind: "help" });
    expect(parseArgs(["--help"])).toEqual({ kind: "help" });
    expect(parseArgs(["download", "-h"])).toEqual({ kind: "help" });
    expect(parseArgs(["--version"])).toEqual({ kind: "version" });
    expect(parseArgs(["-v"])).toEqual({ kind: "version" });
  });

  it("parses values, flags and the default downloads root", () => {
    const parsed = parseArgs([
      "download",
      "--since", "2024-01-01T00:00:00Z",
      "--until", "2024-06-01T00:00:00Z",
      "--time-field", "created",
      "--out", "./saved",
      "--include-archived",
      "--no-media",
      "--max-media-size", "2MB",
      "--limit", "3",
      "--backend", "bctl",
      "--session", "research",
      "--cdp-url", "http://127.0.0.1:9333",
    ]);
    expect(parsed).toEqual({ kind: "download", options: {
      since: "2024-01-01T00:00:00Z",
      until: "2024-06-01T00:00:00Z",
      sinceMs: Date.parse("2024-01-01T00:00:00Z"),
      untilMs: Date.parse("2024-06-01T00:00:00Z"),
      timeField: "created",
      outRoot: "./saved",
      includeArchived: true,
      noMedia: true,
      maxMediaBytes: 2 * 1024 * 1024,
      limit: 3,
      backend: "bctl",
      session: "research",
      cdpUrl: "http://127.0.0.1:9333",
    } });
    vi.stubEnv("DL_ROOT", undefined);
    vi.stubEnv("CHATGPT_ARCHIVE_DOWNLOADS", undefined);
    expect(parseArgs(["download"])).toEqual({ kind: "download", options: {
      since: null,
      until: null,
      sinceMs: null,
      untilMs: null,
      timeField: "updated",
      outRoot: join(homedir(), ".local", "share", "dl", "chatgpt"),
      includeArchived: false,
      noMedia: false,
      maxMediaBytes: 16 * 1024 * 1024,
      limit: null,
      backend: undefined,
      session: undefined,
      cdpUrl: undefined,
    } });
  });

  it("accepts joined option forms", () => {
    const split = parseArgs(["download", "--time-field=updated", "--limit=2", "--out=/tmp/archive"]);
    const separate = parseArgs(["download", "--time-field", "updated", "--limit", "2", "--out", "/tmp/archive"]);
    expect(split).toEqual(separate);
  });

  it("prefers an explicit output over the archive override and shared root", () => {
    vi.stubEnv("CHATGPT_ARCHIVE_DOWNLOADS", undefined);
    vi.stubEnv("DL_ROOT", "/shared");
    expect(parseArgs(["download"])).toMatchObject({ options: { outRoot: "/shared/chatgpt" } });
    vi.stubEnv("CHATGPT_ARCHIVE_DOWNLOADS", "/archive");
    expect(parseArgs(["download"])).toMatchObject({ options: { outRoot: "/archive" } });
    expect(parseArgs(["download", "--out", "/explicit"])).toMatchObject({ options: { outRoot: "/explicit" } });
  });

  it("rejects invalid commands, flags, values and limits with UsageError", () => {
    expect(() => parseArgs(["nope"])).toThrow(UsageError);
    expect(() => parseArgs(["nope"])).toThrow("Unknown command");
    expect(() => parseArgs(["download", "--bogus"])).toThrow("Unknown option: --bogus");
    expect(() => parseArgs(["download", "--out"])).toThrow("Missing value for --out");
    expect(() => parseArgs(["download", "extra"])).toThrow("Unexpected argument");
    expect(() => parseArgs(["download", "--time-field", "other"])).toThrow("created or updated");
    expect(() => parseArgs(["download", "--since", "yesterday"])).toThrow("ISO-8601");
    expect(() => parseArgs(["download", "--limit", "0"])).toThrow("positive integer");
    expect(() => parseArgs(["download", "--limit", "-2"])).toThrow("Missing value for --limit");
    expect(() => parseArgs(["download", "--limit", "1.5"])).toThrow("positive integer");
    expect(() => parseArgs(["download", "--max-media-size", "1.5MB"])).toThrow("--max-media-size");
    expect(parseArgs(["download", "--max-media-size=0"])).toMatchObject({ options: { maxMediaBytes: 0 } });
    expect(() => parseArgs(["download", "--include-archived", "--include-archived"])).toThrow("Repeated option");
  });

  it("documents the attach, timeframe, resume and media contract", () => {
    const USAGE = usage();
    expect(USAGE).toEqual(referenceUsage);
    const options = USAGE.split("Options:\n")[1]!.split("\n\n")[0]!;
    const names = options.match(/(?<!\S)--?[a-z-]+/gu) ?? [];
    expect(names).toContain("-h");
    expect(new Set(names).size).toBe(names.length);
    expect(USAGE).toContain("127.0.0.1:9222");
    expect(USAGE).toContain("--include-archived");
    expect(USAGE).toContain("ISO-8601");
    expect(USAGE).toContain("append-only");
    expect(USAGE).toContain("dl chatgpt dedup [--out DIR]");
    expect(parseArgs(["dedup", "--help"])).toEqual({ kind: "help" });
    expect(USAGE).toContain("resumes");
    expect(USAGE).toContain("--no-media");
    expect(USAGE).toContain("best-effort");
    expect(USAGE).toContain("--max-media-size");
    expect(USAGE).toContain("state.json");
    expect(USAGE).toContain("Ctrl-C");
  });
});

function outcome(parse: typeof reference, argv: string[]) {
  try {
    return { command: parse(argv) };
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    return { error: error.message };
  }
}

describe("native ChatGPT options", () => {
  it("matches the reference command or full diagnostic", () => {
    const cases = [
      [], ["download", "--bad", "-h"], ["nope", "-h"], ["dedup", "--out=a=b"],
      ["dedup", "first", "second"], ["download", "first", "--bad"],
      ["download", "--", "-literal"], ["download", "--no-media=1"],
      ["download", "--out=日本語=a", "-limit=1e2", "--since=2024-02-03", "--until=2024-02-04"],
      ["download", "--since=bad", "--max-media-size=bad", "--limit=bad"],
      ["download", "--time-field=bad", "--since=bad"], ["download", "--session=", "--no-media"],
      ["download", "--time-field=created", "--out=a", "--out=b"],
      ...["0", "1b", "000002Kb", "12M", "2GB", "9007199254740991", "9007199254740992",
        "99999999999999999999999", "8388608gb", "2.5MB", "16MB "].map(size => ["download", "--max-media-size=" + size]),
    ];
    for (const argv of cases) expect(outcome(parseArgs, argv), argv.join(" ")).toEqual(outcome(reference, argv));
  });

  it("matches calendar normalization, explicit offsets and local wall times", () => {
    for (const value of [
      "1970-01-01", "1969-12-31T23:59:59.999999Z", "2024-02-29T00:15:01.7+05:30",
      "2024-03-10T02:30", "2024-11-03T01:30:00", "2024-02-30", "2023-01-01T24:00Z",
      "2026-05-01T01:00-0700", "2026-01-01+0100", "2024-05-01T12:00+25:00",
      "1500-01-01", "3000-01-01", "January 1, 2024",
    ]) {
      const argv = ["download", "--since=" + value, "--until=" + value];
      expect(outcome(parseArgs, argv), value).toEqual(outcome(reference, argv));
    }
  });

  it("matches Number syntax and error precedence", () => {
    const cases = [
      ["--since=bad", "--until=worse", "--limit=0"],
      ["--until=bad", "--limit=1.5"], ["--max-media-size=bad", "--limit=0"],
      ...["0", "1.50", "003", "+2", ".2e1", "1e-1", "0x10", " 2 ", "1e309", "9007199254740993",
        "-1e25", "Infinity", "1_000"].map(limit => ["--limit=" + limit]),
    ];
    for (const flags of cases) {
      const argv = ["download", ...flags];
      expect(outcome(parseArgs, argv), flags.join(" ")).toEqual(outcome(reference, argv));
    }
  });

  it("keeps exit 2 and exact stderr through the public entry point", () => {
    for (const argv of [["download", "--bad"], ["download", "--limit=0"], ["download", "--since=bad", "--max-media-size=bad"], ["dedup", "--", "first", "second"]]) {
      const result = spawnSync(join(import.meta.dirname, "../../dl"), ["chatgpt", ...argv], { encoding: "utf8", timeout: 10000 });
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe(outcome(reference, argv).error + "\n");
    }
  });
});
