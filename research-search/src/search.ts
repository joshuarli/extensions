import { Option, Schema } from "effect";
import { maxCodePoints } from "../../research-core/src/contract.ts";
import { candidateUrl } from "./url.ts";

const MAX_PAGE_SIZE = 25;
export const MAX_IMPORT_SIZE = 100;
const strict = { onExcessProperty: "error" } as const;

const integer = (minimum: number, maximum: number) => Schema.Int.check(Schema.isBetween({ minimum, maximum }));
const line = (maxLength: number) => Schema.String.check(
  maxCodePoints(maxLength),
  Schema.isPattern(/^(?!.*\p{Cc}).*\S.*$/u),
);
const sourceId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/u));
const query = line(512);
const url = Schema.String.check(Schema.isMinLength(1), maxCodePoints(2048));
const title = line(512);

const result = Schema.Union([
  Schema.Struct({ url, title, snippet: Schema.optionalKey(line(1000)) }),
  Schema.Struct({
    type: Schema.Literal("url_citation"),
    url,
    title,
    start_index: integer(0, Number.MAX_SAFE_INTEGER),
    end_index: integer(0, Number.MAX_SAFE_INTEGER),
  }).check(Schema.makeFilter((value) => value.start_index <= value.end_index)),
]);
type ResultRow = typeof result.Type;

export const hostImportSchema = Schema.Struct({
  query,
  importId: sourceId,
  results: Schema.Array(result).check(Schema.isMaxLength(MAX_IMPORT_SIZE)),
});
const decodeImport = Schema.decodeUnknownOption(hostImportSchema, strict);

const decodeRequest = Schema.decodeUnknownOption(Schema.Struct({
  query,
  maxCalls: Schema.optionalKey(integer(1, 40)),
  maxPages: Schema.optionalKey(integer(1, 20)),
  pageSize: Schema.optionalKey(integer(1, MAX_PAGE_SIZE)),
  maxRetries: Schema.optionalKey(integer(0, 4)),
  maxWaitMs: Schema.optionalKey(integer(0, 60_000)),
}), strict);

const response = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("page"),
    results: Schema.Array(result),
    nextCursor: Schema.optionalKey(line(1024)),
  }),
  Schema.Struct({
    kind: Schema.Literals(["rate-limited", "transient"]),
    retryAfterMs: Schema.optionalKey(integer(0, Number.MAX_SAFE_INTEGER)),
  }),
  Schema.Struct({ kind: Schema.Literals(["denied", "unavailable"]) }),
]);
const decodeResponse = Schema.decodeUnknownOption(response, strict);
const decodeSourceId = Schema.decodeUnknownOption(sourceId);

export type SearchProviderReply = typeof response.Type;

export interface SearchProvider {
  readonly id: string;
  search(request: {
    readonly query: string;
    readonly cursor: string | undefined;
    readonly limit: number;
  }): Promise<SearchProviderReply>;
}

export interface SearchClock {
  sleep(ms: number): Promise<void>;
}

type Outcome =
  | { readonly kind: "complete" | "no-results" | "denied" | "unavailable" | "provider-error" | "transient" }
  | { readonly kind: "budget"; readonly limit: "calls" | "pages" }
  | { readonly kind: "rate-limited"; readonly retryAfterMs: number }
  | { readonly kind: "invalid-response"; readonly reason: "shape" | "url" | "cursor-loop" };

type Sighting = ResultRow & { readonly page: number; readonly rank: number };

interface Candidate {
  readonly url: string;
  readonly sightings: readonly Sighting[];
}

interface QueryHistory {
  readonly version: 1;
  readonly source: { readonly kind: "provider" | "host-agent"; readonly id: string };
  readonly query: string;
  readonly calls: number;
  readonly pages: number;
  readonly rows: number;
  readonly waitedMs: number;
  readonly candidateUrls: readonly string[];
  readonly outcome: Outcome;
}

export type SearchResult =
  | { readonly candidates: readonly Candidate[]; readonly history: QueryHistory }
  | { readonly error: "invalid-input"; readonly reason: "shape" | "url" };

const wallClock: SearchClock = {
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

function oversizedResults(value: unknown, limit: number): boolean {
  return typeof value === "object" && value !== null && "results" in value
    && Array.isArray(value.results) && value.results.length > limit;
}

function addPage(candidates: Map<string, Sighting[]>, rows: readonly ResultRow[], page: number): boolean {
  const normalized: { url: string; sighting: Sighting }[] = [];
  for (const [index, row] of rows.entries()) {
    const url = candidateUrl(row.url);
    if (url === undefined) return false;
    normalized.push({ url, sighting: { ...row, page, rank: index + 1 } });
  }
  for (const { url, sighting } of normalized) {
    const previous = candidates.get(url);
    if (previous === undefined) candidates.set(url, [sighting]);
    else previous.push(sighting);
  }
  return true;
}

function completed(candidates: ReadonlyMap<string, readonly Sighting[]>): Outcome {
  return { kind: candidates.size === 0 ? "no-results" : "complete" };
}

function resultWithHistory(candidates: ReadonlyMap<string, readonly Sighting[]>, history: Omit<QueryHistory, "version" | "candidateUrls">): SearchResult {
  return {
    candidates: [...candidates].map(([url, sightings]) => ({ url, sightings })),
    history: { version: 1, ...history, candidateUrls: [...candidates.keys()] },
  };
}

/** Imports one structured, ordered host-agent batch without doing I/O. */
export function importHostSearch(input: unknown): SearchResult {
  if (oversizedResults(input, MAX_IMPORT_SIZE)) return { error: "invalid-input", reason: "shape" };
  const decoded = decodeImport(input);
  if (Option.isNone(decoded)) return { error: "invalid-input", reason: "shape" };

  const { query, importId, results } = decoded.value;
  const candidates = new Map<string, Sighting[]>();
  if (!addPage(candidates, results, 1)) return { error: "invalid-input", reason: "url" };
  return resultWithHistory(candidates, {
    source: { kind: "host-agent", id: importId },
    query: query.trim(),
    calls: 0,
    pages: 1,
    rows: results.length,
    waitedMs: 0,
    outcome: completed(candidates),
  });
}

/** Runs one bounded query against an injected provider and returns its history value. */
export async function runSearch(input: unknown, provider: SearchProvider, clock: SearchClock = wallClock): Promise<SearchResult> {
  const decoded = decodeRequest(input);
  const id = decodeSourceId(provider.id);
  if (Option.isNone(decoded) || Option.isNone(id)) return { error: "invalid-input", reason: "shape" };

  const { maxCalls = 40, maxPages = 10, pageSize = 20, maxRetries = 2, maxWaitMs = 10_000 } = decoded.value;
  const query = decoded.value.query.trim();
  const candidates = new Map<string, Sighting[]>();
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  let calls = 0;
  let pages = 0;
  let rows = 0;
  let retries = 0;
  let waitedMs = 0;
  const finish = (outcome: Outcome) => resultWithHistory(candidates, {
    source: { kind: "provider", id: id.value }, query, calls, pages, rows, waitedMs, outcome,
  });

  while (calls < maxCalls && pages < maxPages) {
    calls++;
    let raw: unknown;
    try {
      raw = await provider.search({ query, cursor, limit: pageSize });
    } catch {
      return finish({ kind: "provider-error" });
    }
    if (oversizedResults(raw, pageSize)) return finish({ kind: "invalid-response", reason: "shape" });
    const reply = decodeResponse(raw);
    if (Option.isNone(reply)) return finish({ kind: "invalid-response", reason: "shape" });

    const value = reply.value;
    switch (value.kind) {
      case "denied":
      case "unavailable":
        return finish({ kind: value.kind });
      case "rate-limited":
      case "transient": {
        const delay = Math.max(250 * (2 ** retries), value.retryAfterMs ?? 0);
        if (calls === maxCalls || retries === maxRetries || waitedMs + delay > maxWaitMs) {
          return value.kind === "rate-limited"
            ? finish({ kind: "rate-limited", retryAfterMs: value.retryAfterMs ?? delay })
            : finish({ kind: "transient" });
        }
        await clock.sleep(delay);
        waitedMs += delay;
        retries++;
        break;
      }
      case "page": {
        const next = value.nextCursor;
        if (next !== undefined && seenCursors.has(next)) {
          return finish({ kind: "invalid-response", reason: "cursor-loop" });
        }
        if (!addPage(candidates, value.results, pages + 1)) {
          return finish({ kind: "invalid-response", reason: "url" });
        }
        pages++;
        rows += value.results.length;
        retries = 0;
        if (next === undefined) return finish(completed(candidates));
        seenCursors.add(next);
        cursor = next;
        break;
      }
    }
  }
  return finish({ kind: "budget", limit: pages === maxPages ? "pages" : "calls" });
}
