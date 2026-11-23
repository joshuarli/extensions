import { parseCliArgs, UsageError } from "../../lib/cli.ts";

const options = [
  { name: "cdp-url", value: "URL", description: "CDP endpoint of the running Helium browser" },
  { name: "sample", value: "PATH", description: "TSV sample containing a shortid column" },
  { name: "out", value: "DIR", description: "output directory outside the repository" },
] as const;

export const help = [
  "Usage: instagram spike --cdp-url URL --sample PATH --out DIR",
  "",
  "  spike  Compare read-only Instagram acquisition with the completed Python oracle.",
  ...options.map((option) => `  --${option.name} ${option.value}  ${option.description} (required)`),
  "  -h, --help  Show this help",
  "",
  "Example: instagram spike --cdp-url http://127.0.0.1:9222 --sample ~/.local/share/instagram-spike/sample.tsv --out ~/.local/share/instagram-spike/ts",
  "",
].join("\n");

export function parseArgs(argv: string[]): { kind: "help" } | { kind: "spike"; cdpUrl: string; sample: string; out: string } {
  if (argv.length === 0 || argv.includes("-h") || argv.includes("--help")) return { kind: "help" };
  const parsed = parseCliArgs(argv, { values: options.map((option) => option.name), flags: [], maxPositionals: 1 });
  if (parsed.positional[0] !== "spike") throw new UsageError("Expected the spike command; see instagram -h");
  const cdpUrl = parsed.values.get("cdp-url");
  const sample = parsed.values.get("sample");
  const out = parsed.values.get("out");
  if (!cdpUrl || !sample || !out) throw new UsageError("spike requires --cdp-url, --sample and --out; see instagram -h");
  let url: URL;
  try { url = new URL(cdpUrl); } catch { throw new UsageError("Invalid --cdp-url"); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new UsageError("Invalid --cdp-url");
  return { kind: "spike", cdpUrl, sample, out };
}
