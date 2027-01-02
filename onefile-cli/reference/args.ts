import { dirname, join, resolve } from "node:path";
import { parseCliArgs, UsageError, type ArgSchema } from "../../lib/cli.ts";

import { downloadRoot } from "../../lib/download-root.ts";

export { UsageError };

const valueOptions = [
    { name: "out", value: "DIR", description: "output directory (ONEFILE_OUT; default $DL_ROOT/onefile)" },
    { name: "backend", value: "helium|bctl", description: "browser backend (ONEFILE_BACKEND; default helium)" },
    { name: "session", value: "NAME", description: "bctl session (ONEFILE_SESSION; default onefile)" },
    { name: "cdp-url", value: "URL", description: "attach to CDP (ONEFILE_CDP_URL; default http://127.0.0.1:9222)" },
  ] as const,
  flagOptions = [
    {
      name: "portable",
      description: "write one .portable.html that opens without a local server (about a third larger)",
    },
  ] as const,
  schema: ArgSchema = {
    values: valueOptions.map((option) => option.name),
    flags: flagOptions.map((option) => option.name),
    maxPositionals: 1,
  },
  explodeSchema: ArgSchema = { values: ["out"], flags: [], maxPositionals: 1 },
  repackSchema: ArgSchema = { values: ["out"], flags: ["portable"], maxPositionals: 1 };

export interface SaveOptions {
  url: string;
  out: string;
  backend: string;
  session: string;
  cdpUrl: string | undefined;
  portable: boolean;
}
export interface ExplodeOptions { archive: string; out: string }
export interface RepackOptions { archive: string; out: string; portable: boolean }
export type Command =
  | { kind: "help" }
  | { kind: "version" }
  | { kind: "save"; options: SaveOptions }
  | { kind: "explode"; options: ExplodeOptions }
  | { kind: "repack"; options: RepackOptions };
export const help = `onefile — save a web page as a self-extracting archive\n\nUsage:\n  dl onefile <url> [options]\n  dl onefile save <url> [options]\n  dl onefile explode <archive> [--out DIR]\n  dl onefile repack <archive> [--out DIR] [--portable]\n\nSave options:\n${valueOptions.map((o) => `  --${o.name} ${o.value}  ${o.description}`).join("\n")}\n${flagOptions.map((o) => `  --${o.name}  ${o.description}`).join("\n")}\n  --help, -h  show help\n  --version, -v  show version\n\nExplode options:\n  --out DIR  directory for the exported folder (default: the archive's directory)\n\nRepack options:\n  --out DIR  output directory (default: the archive's directory)\n  --portable  write the inline single-file layout instead of the appended one\n\nExamples:\n  pnpm dl onefile save https://example.com/ --out ./saved\n  pnpm dl onefile save https://example.com/ --portable\n  pnpm dl onefile explode "./saved/Example.u.zip.html"\n  pnpm dl onefile repack "./saved/Example.u.zip.html" --portable\n`;
export function outputDirectory(out: string | undefined, env: NodeJS.ProcessEnv = process.env): string {
  return resolve(out ?? (env["ONEFILE_OUT"] || join(downloadRoot(env), "onefile")));
}
export function parseArgs(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): Command {
  if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) return { kind: "help" };
  if (argv.length === 1 && (argv[0] === "--version" || argv[0] === "-v")) return { kind: "version" };
  if (argv[0] === "explode") {
    const parsed = parseCliArgs(argv.slice(1), explodeSchema),
      archive = parsed.positional[0];
    if (!archive) throw new UsageError("Missing archive path for explode");
    const archivePath = resolve(archive);
    return {
      kind: "explode",
      options: {
        archive: archivePath,
        out: resolve(parsed.values.get("out") ?? dirname(archivePath)),
      },
    };
  }
  if (argv[0] === "repack") {
    const parsed = parseCliArgs(argv.slice(1), repackSchema),
      archive = parsed.positional[0];
    if (!archive) throw new UsageError("Missing archive path for repack");
    const archivePath = resolve(archive);
    return {
      kind: "repack",
      options: {
        archive: archivePath,
        out: resolve(parsed.values.get("out") ?? dirname(archivePath)),
        portable: parsed.flags.has("portable"),
      },
    };
  }
  if (argv[0] !== "save") throw new UsageError(`Unknown command: ${argv[0]}`);
  const parsed = parseCliArgs(argv.slice(1), schema);
  const url = parsed.positional[0];
  if (!url) throw new UsageError("Missing URL for save");
  try { const candidate = new URL(url); if (candidate.protocol !== "http:" && candidate.protocol !== "https:") throw new Error(); }
  catch { throw new UsageError(`Invalid HTTP(S) URL: ${url}`); }
  const backend = parsed.values.get("backend") ?? env["ONEFILE_BACKEND"] ?? "helium";
  if (backend !== "helium" && backend !== "bctl") throw new UsageError(`Unknown backend: ${backend}`);
  return { kind: "save", options: {
    url,
    out: outputDirectory(parsed.values.get("out"), env),
    backend,
    session: parsed.values.get("session") ?? env["ONEFILE_SESSION"] ?? "onefile",
    cdpUrl: parsed.values.get("cdp-url") ?? env["ONEFILE_CDP_URL"],
    portable: parsed.flags.has("portable"),
  } };
}
