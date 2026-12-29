import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseCliArgs, UsageError, type ArgSchema } from "../../lib/cli.ts";
import { parseMediaSize } from "../../lib/media.ts";
import { DEFAULT_MAX_MEDIA_BYTES, parseArgs, usage, type Command, type ParsedArgs } from "../src/args.ts";
import { downloadsRoot } from "../src/state.ts";

const USAGE = usage();

afterEach(() => vi.unstubAllEnvs());

describe("x arguments", () => {
  it("returns help and version commands", () => {
    expect(parseArgs([])).toEqual({ kind: "help" });
    expect(parseArgs(["--help"])).toEqual({ kind: "help" });
    expect(parseArgs(["download", "-h"])).toEqual({ kind: "help" });
    expect(parseArgs(["--version"])).toEqual({ kind: "version" });
  });

  it("accepts both option forms and flags", () => {
    const split = parseArgs(["download", "self", "--out", "./saved", "--backend", "bctl", "--no-render", "--no-context"]);
    const joined = parseArgs(["download", "self", "--out=./saved", "--backend=bctl", "--no-render", "--no-context"]);
    expect(split).toEqual(joined);
    expect(split).toMatchObject({ kind: "download", args: {
      batches: [{ self: "[1/1] self" }],
      options: { action: "download", outRoot: "./saved", backend: "bctl", render: false },
      profileOptions: ["--no-render", "--no-context", "--out=./saved", "--backend=bctl"],
    } });
  });

  it("accepts multiple targets in order", () => {
    expect(parseArgs(["download", "inve1ns", "cleanjpg", "@third"])).toMatchObject({
      kind: "download",
      args: { batches: [["inve1ns", "cleanjpg", "@third"]] },
    });
  });

  it("accepts self mixed with profiles and options between targets", () => {
    const parsed = parseArgs(["download", "self", "--out", "./saved", "inve1ns", "cleanjpg", "--no-render"]);
    expect(parsed).toMatchObject({
      kind: "download",
      args: {
        batches: [{ self: "[1/3] self" }, ["inve1ns", "cleanjpg"]],
        options: { outRoot: "./saved", render: false },
      },
    });
  });

  it("selects the action from flags and rejects contradictory ones", () => {
    expect(parseArgs(["download", "self", "--export-only"])).toMatchObject({ args: { options: { action: "export" } } });
    expect(parseArgs(["download", "self", "--collect-only"])).toMatchObject({ args: { options: { action: "collect" } } });
    expect(() => parseArgs(["download", "self", "--export-only", "--collect-only"])).toThrow("mutually exclusive");
  });

  it("accepts --single-file and --history for profiles only", () => {
    expect(parseArgs(["download", "alice", "--single-file", "--history", "2021-11"]))
      .toMatchObject({ args: { profileOptions: ["--single-file", "--history=2021-11"] } });
    expect(parseArgs(["download", "alice"])).toMatchObject({ args: { profileOptions: [] } });
    expect(() => parseArgs(["download", "alice", "self", "--single-file"])).toThrow("--single-file works only");
    expect(() => parseArgs(["download", "alice", "--single-file", "--collect-only"])).toThrow("--single-file works only");
    expect(() => parseArgs(["download", "alice", "self", "--history=all"])).toThrow("--history works only");
  });

  it("defaults the downloads root and the media size limit", () => {
    expect(parseArgs(["download", "self"])).toMatchObject({ args: { options: {
      outRoot: downloadsRoot(),
      maxMediaBytes: 16 * 1024 * 1024,
    } } });
    expect(DEFAULT_MAX_MEDIA_BYTES).toBe(16 * 1024 * 1024);
  });

  it("prefers an explicit output over the archive override and shared root", () => {
    vi.stubEnv("X_ARCHIVE_DOWNLOADS", undefined);
    vi.stubEnv("DL_ROOT", "/shared");
    expect(parseArgs(["download", "self"])).toMatchObject({ args: { options: { outRoot: "/shared/x" } } });
    vi.stubEnv("X_ARCHIVE_DOWNLOADS", "/archive");
    expect(parseArgs(["download", "self"])).toMatchObject({ args: { options: { outRoot: "/archive" } } });
    expect(parseArgs(["download", "self", "--out", "/explicit"])).toMatchObject({ args: { options: { outRoot: "/explicit" } } });
  });

  it("parses media size units and zero", () => {
    expect(parseMaxMediaSize("16MB")).toBe(16 * 1024 * 1024);
    expect(parseMaxMediaSize("500kb")).toBe(500 * 1024);
    expect(parseMaxMediaSize("2g")).toBe(2 * 1024 * 1024 * 1024);
    expect(parseMaxMediaSize("4096")).toBe(4096);
    expect(parseMaxMediaSize("0")).toBe(0);
    expect(() => parseMaxMediaSize("-1")).toThrow("--max-media-size");
    expect(() => parseMaxMediaSize("1.5MB")).toThrow("--max-media-size");
    expect(() => parseMaxMediaSize("16TB")).toThrow("--max-media-size");
    expect(parseArgs(["download", "self", "--max-media-size=1MB"])).toMatchObject({
      args: { options: { maxMediaBytes: 1024 * 1024 } },
    });
  });

  it("rejects missing targets, unknown options, and unknown commands", () => {
    expect(() => parseArgs(["download"])).toThrow("download needs at least one target");
    expect(() => parseArgs(["download", "self", "--bogus"])).toThrow("Unknown option: --bogus");
    expect(() => parseArgs(["nope"])).toThrow("Unknown command");
  });

  it("parses the lists command without targets", () => {
    const command = parseArgs(["lists", "--out", "/tmp/x-lists"]);
    expect(command.kind).toBe("lists");
    if (command.kind !== "lists") throw new Error("expected lists");
    expect(command.args.options.outRoot).toBe("/tmp/x-lists");
  });

  it("exposes the usage text for the entry point", () => {
    expect(USAGE).toContain("x download self");
    expect(USAGE).toContain("x lists");
  });
});

function parseMaxMediaSize(value: string): number {
  const command = parseArgs(["download", "self", "--max-media-size=" + value]);
  if (command.kind !== "download") throw new Error("Expected a download");
  return command.args.options.maxMediaBytes;
}

function referenceSize(value: string): number {
  try {
    return parseMediaSize(value);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new UsageError(`${detail}\n\n${USAGE}`);
  }
}

const schema: ArgSchema = {
  values: ["out", "backend", "session", "cdp-url", "max-media-size", "history"],
  flags: ["export-only", "collect-only", "no-render", "no-context", "offline", "single-file"],
  maxPositionals: Number.POSITIVE_INFINITY,
};

function referenceBatches(targets: readonly string[]): ParsedArgs["batches"] {
  const batches: Array<ParsedArgs["batches"][number]> = [];
  for (let next = 0; next < targets.length;) {
    const first = targets[next]!;
    if (first === "self") {
      next++;
      batches.push({ self: `[${next}/${targets.length}] self` });
      continue;
    }
    const following = targets.indexOf("self", next);
    const end = following < 0 ? targets.length : following;
    batches.push([first, ...targets.slice(next + 1, end)]);
    next = end;
  }
  return batches;
}

function reference(argv: readonly string[]): Command {
  const [command, ...rest] = argv;
  if (!command || command === "--help" || command === "-h") return { kind: "help" };
  if (command === "--version" || command === "-v") return { kind: "version" };
  if (command !== "download" && command !== "lists") throw new UsageError(`Unknown command "${command}".\n\n${USAGE}`);
  if (rest.includes("--help") || rest.includes("-h")) return { kind: "help" };
  const parsed = parseCliArgs(rest, command === "lists" ? { values: ["out", "backend", "session", "cdp-url"], flags: [], maxPositionals: 0 } : schema);
  if (command === "lists") {
    return { kind: "lists", args: {
      command,
      batches: [],
      profileOptions: [],
      options: {
        action: "download",
        outRoot: parsed.values.get("out") ?? downloadsRoot(),
        render: false,
        maxMediaBytes: DEFAULT_MAX_MEDIA_BYTES,
        backend: parsed.values.get("backend"),
        session: parsed.values.get("session"),
        cdpUrl: parsed.values.get("cdp-url"),
      },
    } };
  }
  const targets = parsed.positional;
  if (targets.length === 0) throw new UsageError(`download needs at least one target: self, @handle, or a profile URL.\n\n${USAGE}`);
  if (parsed.flags.has("export-only") && parsed.flags.has("collect-only")) {
    throw new UsageError(`--export-only and --collect-only are mutually exclusive.\n\n${USAGE}`);
  }
  if (parsed.flags.has("single-file") && (targets.includes("self") || parsed.flags.has("collect-only"))) {
    throw new UsageError(`--single-file works only when exporting profiles, not with self or --collect-only.\n\n${USAGE}`);
  }
  if (parsed.values.has("history") && targets.includes("self")) {
    throw new UsageError(`--history works only with profiles, not with self.\n\n${USAGE}`);
  }
  const action: ParsedArgs["options"]["action"] = parsed.flags.has("export-only") ? "export"
    : parsed.flags.has("collect-only") ? "collect"
    : "download";
  return { kind: "download", args: {
    command,
    batches: referenceBatches(targets),
    profileOptions: [
      ...[...parsed.flags].map((name) => `--${name}`),
      ...[...parsed.values].map(([name, value]) => `--${name}=${value}`),
    ],
    options: {
      action,
      outRoot: parsed.values.get("out") ?? downloadsRoot(),
      render: !parsed.flags.has("no-render"),
      maxMediaBytes: parsed.values.has("max-media-size")
        ? referenceSize(parsed.values.get("max-media-size")!)
        : DEFAULT_MAX_MEDIA_BYTES,
      backend: parsed.values.get("backend"),
      session: parsed.values.get("session"),
      cdpUrl: parsed.values.get("cdp-url"),
    },
  } };
}

function outcome(parse: typeof reference, argv: string[]) {
  try {
    return { command: parse(argv) };
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    return { error: error.message };
  }
}

describe("native X command parity", () => {
  it("keeps the original targets, forwarded options, defaults and diagnostics", () => {
    const cases = [
      ["download", "self", "self", "alice", "@bob", "self", "carol", "self"],
      ["--version"], ["lists", "--help"], ["oops", "--help"], ["lists", "--out=x=y", "--backend=helium"],
      ["lists", "--no-render"], ["lists", "--", "first", "second"], ["download", "--no-render"],
      ["download", "--session=s", "alice", "--no-render", "--out=日本語", "self", "--no-context", "--backend=bctl", "--", "-literal"],
      ["download", "self", "--out", "--no-render"], ["download", "self", "--offline=1"],
      ["download", "self", "--export-only", "--collect-only", "--single-file"],
      ["download", "self", "--history=all"], ["download", "self", "--no-render", "--no-render"],
      ["download", "self", "--session=s", "--session=t"],
      ["download", "alice", "--history=all", "--single-file", "--offline", "--max-media-size=0"],
      ...["2GB", "1kb", "16MB", "9007199254740991", "8388608GB", "1.1"].map(n => ["download", "self", "--max-media-size=" + n]),
    ];
    for (const argv of cases) expect(outcome(parseArgs, argv), argv.join(" ")).toEqual(outcome(reference, argv));
  });

  it("reports invalid combinations before launching the host", () => {
    for (const argv of [["lists", "--no-render"], ["download", "self", "--single-file"], ["download", "self", "--max-media-size=2.5MB"]]) {
      const result = spawnSync(join(import.meta.dirname, "../../dl"), ["x", ...argv], { encoding: "utf8", timeout: 10000 });
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe(outcome(reference, argv).error + "\n");
    }
  });

  it("declares every long and short option once", () => {
    const options = USAGE.split("Options:\n")[1]!.split("\n\n")[0]!;
    const names = [...options.matchAll(/^  (--[a-z-]+)(?:, (-[a-z]))?/gmu)].flatMap(match => match.slice(1).filter(Boolean));
    expect(names).toContain("-h");
    expect(new Set(names).size).toBe(names.length);
  });
});
