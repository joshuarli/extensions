import { join } from "node:path";
import { Schema } from "effect";
import { UsageError } from "../../lib/cli.ts";
import { downloadRoot } from "../../lib/download-root.ts";

const optional = Schema.NullOr(Schema.String);
const decode = Schema.decodeUnknownSync(Schema.Struct({
  kind: Schema.Literals(["collect", "derive", "report", "bootstrap", "track", "observe", "enrich", "follow"]),
  feed: Schema.Literals(["home-for-you", "home-following"]),
  project: Schema.String, handles: Schema.String, pages: Schema.String,
  out: optional, ledger: optional, cdpUrl: optional, backend: optional, session: optional,
  checkLinks: Schema.Boolean, dryRun: Schema.Boolean,
}));

function defaultOutDir(project: string): string {
  if (process.env["X_DISCOVERY_OUT"]) return process.env["X_DISCOVERY_OUT"];
  return join(downloadRoot(), "x", "discovery", project);
}

export function decodeCommand(raw: string) {
  const parsed = decode(JSON.parse(raw));
  const maxPages = Number(parsed.pages);
  if (!Number.isInteger(maxPages) || maxPages < 1) {
    throw new UsageError("--max-pages must be a positive integer.");
  }
  return {
    kind: parsed.kind,
    args: {
      handles: parsed.handles.split(",").map((handle) => handle.trim()).filter(Boolean),
      project: parsed.project,
      ledger: parsed.ledger ?? undefined,
      cdpUrl: parsed.cdpUrl ?? process.env["X_DISCOVERY_CDP_URL"] ?? "http://127.0.0.1:9222",
      outDir: parsed.out ?? defaultOutDir(parsed.project),
      maxPages,
      feed: parsed.feed,
      backend: parsed.backend ?? undefined,
      session: parsed.session ?? undefined,
      checkLinks: parsed.checkLinks,
      dryRun: parsed.dryRun,
    },
  };
}
