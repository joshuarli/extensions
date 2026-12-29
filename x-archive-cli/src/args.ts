import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { Schema } from "effect";
import { UsageError } from "../../lib/cli.ts";
import { DEFAULT_MAX_MEDIA_BYTES } from "../../lib/media.ts";
import { downloadsRoot } from "./state.ts";

export { UsageError };

const root = join(import.meta.dirname, "../..");

export function usage(): string {
  return execFileSync(join(root, "xsh/run"), [join(root, "x-archive/main.xsh"), "--help"], { encoding: "utf8" });
}

const batch = Schema.Union([Schema.Struct({ self: Schema.String }), Schema.NonEmptyArray(Schema.String)]);

export interface ParsedArgs {
  command: string;
  batches: readonly (typeof batch.Type)[];
  /** The options as given, for x-profile. */
  profileOptions: readonly string[];
  options: {
    action: "download" | "collect" | "export";
    outRoot: string;
    render: boolean;
    maxMediaBytes: number;
    backend: string | undefined;
    session: string | undefined;
    cdpUrl: string | undefined;
  };
}

export type Command =
  | { kind: "help" }
  | { kind: "version" }
  | { kind: "download"; args: ParsedArgs }
  | { kind: "lists"; args: ParsedArgs }
  | { kind: "self"; args: ParsedArgs };

export { DEFAULT_MAX_MEDIA_BYTES };

const optional = Schema.NullOr(Schema.String);
const decode = Schema.decodeUnknownSync(Schema.Union([
  Schema.Struct({ kind: Schema.Literal("help") }),
  Schema.Struct({ kind: Schema.Literal("version") }),
  Schema.Struct({
    kind: Schema.Literals(["lists", "download", "self"]),
    batches: Schema.Array(batch), profileOptions: Schema.Array(Schema.String),
    action: Schema.Literals(["download", "collect", "export"]), render: Schema.Boolean,
    maxMediaBytes: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
    out: optional, backend: optional, session: optional, cdpUrl: optional,
  }),
]));

export function decodeCommand(raw: string): Command {
  const parsed = decode(JSON.parse(raw));
  if (parsed.kind === "help" || parsed.kind === "version") return parsed;
  return { kind: parsed.kind, args: {
    command: parsed.kind, batches: parsed.batches, profileOptions: parsed.profileOptions,
    options: {
      action: parsed.action, outRoot: parsed.out ?? downloadsRoot(),
      render: parsed.render, maxMediaBytes: parsed.maxMediaBytes,
      backend: parsed.backend ?? undefined, session: parsed.session ?? undefined, cdpUrl: parsed.cdpUrl ?? undefined,
    },
  } };
}

export function parseArgs(argv: readonly string[]): Command {
  const result = spawnSync(join(root, "xsh/run"), [join(root, "x-archive/options.xsh"), ...argv], { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status === 2) throw new UsageError(result.stderr.replace(/\n$/u, ""));
  if (result.status !== 0) throw new Error(result.stderr || "Could not read X archive options.");
  return decodeCommand(result.stdout);
}
