import { execFileSync } from "node:child_process";
import { Schema } from "effect";
import { UsageError } from "../../lib/cli.ts";
import type { TimeField } from "../../chatgpt-archive-core/src/index.ts";
import { join } from "node:path";
import { downloadRoot } from "../../lib/download-root.ts";

export { UsageError };

const root = join(import.meta.dirname, "../..");

export function usage(): string {
  return execFileSync(join(root, "xsh/run"), [join(root, "chatgpt/help.xsh")], { encoding: "utf8" });
}

export interface DownloadOptions {
  readonly since: string | null;
  readonly until: string | null;
  readonly sinceMs: number | null;
  readonly untilMs: number | null;
  readonly timeField: TimeField;
  readonly outRoot: string;
  readonly includeArchived: boolean;
  readonly noMedia: boolean;
  readonly maxMediaBytes: number;
  readonly limit: number | null;
  readonly backend: string | undefined;
  readonly session: string | undefined;
  readonly cdpUrl: string | undefined;
}

export type Command =
  | { readonly kind: "help" }
  | { readonly kind: "version" }
  | { readonly kind: "download"; readonly options: DownloadOptions }
  | { readonly kind: "dedup"; readonly outRoot: string };

function parseTimestamp(value: string, name: string): number {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) {
    throw new UsageError(`--${name} must be an ISO-8601 timestamp, got "${value}".\n\n${usage()}`);
  }
  return ms;
}

function parseLimit(value: string): number {
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit < 1) {
    throw new UsageError(`--limit must be a positive integer, got "${value}".\n\n${usage()}`);
  }
  return limit;
}

const optional = Schema.NullOr(Schema.String);
const millis = Schema.NullOr(Schema.Number.check(Schema.isInt()));
const timestamps = { since: optional, until: optional, sinceMs: millis, untilMs: millis };
const limit = Schema.NullOr(Schema.Union([Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0)), Schema.String]));
const decode = Schema.decodeUnknownSync(Schema.Union([
  Schema.Struct({ kind: Schema.Literal("help") }),
  Schema.Struct({ kind: Schema.Literal("version") }),
  Schema.Struct({ kind: Schema.Literal("dedup"), out: optional }),
  Schema.Struct({ kind: Schema.Literal("invalid"), message: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("usage"), message: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("value-error"), ...timestamps, message: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("download"), ...timestamps, timeField: Schema.Literals(["created", "updated"]),
    out: optional, limit, maxMediaBytes: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
    includeArchived: Schema.Boolean, noMedia: Schema.Boolean,
    backend: optional, session: optional, cdpUrl: optional,
  }),
]));

function outputRoot(out: string | null): string {
  return out ?? join(downloadRoot(), "chatgpt");
}

export function parseArgs(argv: readonly string[]): Command {
  const raw = execFileSync(join(root, "xsh/run"), [join(root, "chatgpt/options.xsh"), ...argv], { encoding: "utf8" });
  return decodeCommand(raw);
}

export function decodeCommand(raw: string): Command {
  const parsed = decode(JSON.parse(raw));
  if (parsed.kind === "help" || parsed.kind === "version") return parsed;
  if (parsed.kind === "dedup") return { kind: "dedup", outRoot: outputRoot(parsed.out) };
  if (parsed.kind === "invalid") throw new UsageError(parsed.message);
  if (parsed.kind === "usage") throw new UsageError(parsed.message + "\n\n" + usage());
  const { since, until } = parsed;
  const sinceMs = since === null ? null : parsed.sinceMs ?? parseTimestamp(since, "since");
  const untilMs = until === null ? null : parsed.untilMs ?? parseTimestamp(until, "until");
  if (parsed.kind === "value-error") throw new UsageError(parsed.message + "\n\n" + usage());
  return {
    kind: "download",
    options: {
      since, until, sinceMs, untilMs, timeField: parsed.timeField,
      outRoot: outputRoot(parsed.out), includeArchived: parsed.includeArchived,
      noMedia: parsed.noMedia, maxMediaBytes: parsed.maxMediaBytes,
      limit: typeof parsed.limit === "string" ? parseLimit(parsed.limit) : parsed.limit,
      backend: parsed.backend ?? undefined, session: parsed.session ?? undefined, cdpUrl: parsed.cdpUrl ?? undefined,
    },
  };
}
