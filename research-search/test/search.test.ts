import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { importHostSearch, runSearch, type SearchClock, type SearchProvider, type SearchProviderReply, type SearchResult } from "../src/search.ts";

const fixture: unknown = JSON.parse(readFileSync(new URL("fixtures/bzip-search.json", import.meta.url), "utf8"));
const author = "https://author.example.org/manual.html";
const mirror = "https://mirror.example.net/manual.html";
const request = { query: "bzip release history", pageSize: 3 };
const record = { url: author, title: "Compression notes" };

function historyOf(result: SearchResult) {
  if ("error" in result) throw new Error("Expected a search history.");
  return result.history;
}

function provider(...replies: SearchProviderReply[]) {
  let next = 0;
  const search = vi.fn<SearchProvider["search"]>(async () => {
    const reply = replies[next++];
    if (reply === undefined) throw new Error("Unexpected provider call.");
    return reply;
  });
  return { id: "fixture-index", search };
}

describe("host-agent import", () => {
  it("preserves native citation fields, raw URLs and separate origins", () => {
    const imported = importHostSearch(fixture);
    if ("error" in imported) throw new Error("Expected an imported batch.");
    expect(imported.candidates).toEqual([
      {
        url: author,
        sightings: [
          { type: "url_citation", url: "HTTPS://Author.Example.org:443/manual.html#history", title: "Compression notes", start_index: 12, end_index: 25, page: 1, rank: 1 },
          { type: "url_citation", url: author + "#formats", title: "Compression notes", start_index: 36, end_index: 54, page: 1, rank: 2 },
        ],
      },
      {
        url: mirror,
        sightings: [
          { type: "url_citation", url: mirror + "#history", title: "Compression notes", start_index: 65, end_index: 89, page: 1, rank: 3 },
        ],
      },
      {
        url: "https://catalog.example.com/format?id=2&view=release",
        sightings: [
          { url: "https://catalog.example.com/format?id=2&view=release", title: "Format catalog", snippet: "Catalog entry for a compression format.", page: 1, rank: 4 },
        ],
      },
    ]);
    expect(imported.history).toEqual({
      version: 1,
      source: { kind: "host-agent", id: "host-bzip-1" },
      query: "bzip release history",
      calls: 0,
      pages: 1,
      rows: 4,
      waitedMs: 0,
      candidateUrls: [author, mirror, "https://catalog.example.com/format?id=2&view=release"],
      outcome: { kind: "complete" },
    });
    expect(JSON.stringify(importHostSearch(fixture))).toBe(JSON.stringify(imported));
  });

  it("preserves scheme, hostname aliases and query order as separate identities", () => {
    const urls = [
      "https://example.org/?id=1&id=2",
      "https://example.org/?id=2&id=1",
      "http://example.org/?id=1&id=2",
      "https://www.example.org/?id=1&id=2",
    ];
    const history = historyOf(importHostSearch({
      query: "  bzip   release history  ",
      importId: "q-1",
      results: urls.map((url) => ({ url, title: "Lead" })),
    }));
    expect(history.query).toBe("bzip   release history");
    expect(history.candidateUrls).toEqual(urls);
  });

  it("records a valid empty batch", () => {
    expect(importHostSearch({ query: "empty", importId: "q-1", results: [] })).toMatchObject({
      candidates: [],
      history: { calls: 0, pages: 1, rows: 0, candidateUrls: [], outcome: { kind: "no-results" } },
    });
  });

  it("rejects nonconforming batches and annotations without echoing their inputs", () => {
    const valid = { query: "history", importId: "q-1", results: [record] };
    for (const input of [
      JSON.stringify(valid),
      { ...valid, query: "   " },
      { ...valid, query: "history\n" },
      { ...valid, importId: "q / 1" },
      { ...valid, privateKey: "fixture-secret" },
      { ...valid, results: [{ ...record, headers: { authorization: "fixture-secret" } }] },
      { ...valid, results: [{ ...record, type: "url_citation", start_index: 4, end_index: 1 }] },
      { ...valid, results: [{ ...record, type: "url_citation", start_index: 1 }] },
      { ...valid, results: [{ ...record, type: "file_citation", start_index: 1, end_index: 4 }] },
      { ...valid, results: new Array<unknown>(101).fill(record) },
    ]) {
      expect(importHostSearch(input)).toEqual({ error: "invalid-input", reason: "shape" });
    }
  });

  it("rejects unsafe or ambiguous links atomically", () => {
    for (const url of [
      "//example.org/manual",
      "https:example.org/manual",
      "https:///example.org/manual",
      "file:///tmp/manual",
      "javascript:alert(1)",
      "https://user:secret@example.org/",
      "https://example.org@local.internal/",
      "https://a.example.org\\@internal.local/",
      "https://example.org:444/",
      "https://example.org./",
      "https://ex%61mple.org/",
      "https://Kelvin.example.org/",
      "https://localhost/",
      "https://printer.local/",
      "http://127.0.0.1/",
      "http://2130706433/",
      "http://0x7f.0.0.1/",
      "http://[::1]/",
      "https://example.org/white space",
      "https://example.org/truncated%0",
      "https://example.org/?a%70i_key=fixture-secret",
      "https://example.org/?X-Amz-Signature=fixture-secret",
      "https://example.org/#access_token=fixture-secret",
    ]) {
      expect(importHostSearch({ query: "bzip", importId: "q-1", results: [record, { ...record, url }] }), url)
        .toEqual({ error: "invalid-input", reason: "url" });
    }
  });
});

describe("injected provider", () => {
  it("follows opaque cursors, deduplicates across pages and retains original ranks", async () => {
    const search = provider(
      { kind: "page", results: [record, { ...record, url: mirror }], nextCursor: "opaque-fixture-cursor" },
      { kind: "page", results: [{ ...record, url: author + "#format" }] },
    );
    const outcome = await runSearch(request, search);
    expect(search.search.mock.calls).toEqual([
      [{ query: request.query, cursor: undefined, limit: 3 }],
      [{ query: request.query, cursor: "opaque-fixture-cursor", limit: 3 }],
    ]);
    expect(outcome).toEqual({
      candidates: [
        { url: author, sightings: [{ ...record, page: 1, rank: 1 }, { ...record, url: author + "#format", page: 2, rank: 1 }] },
        { url: mirror, sightings: [{ ...record, url: mirror, page: 1, rank: 2 }] },
      ],
      history: {
        version: 1,
        source: { kind: "provider", id: search.id },
        query: request.query,
        calls: 2, pages: 2, rows: 3, waitedMs: 0,
        candidateUrls: [author, mirror],
        outcome: { kind: "complete" },
      },
    });
    expect(JSON.stringify(outcome)).not.toContain("opaque-fixture-cursor");
  });

  it("distinguishes exhausted empty results from a budget stop", async () => {
    const empty = await runSearch(request, provider(
      { kind: "page", results: [], nextCursor: "more" },
      { kind: "page", results: [] },
    ));
    expect(historyOf(empty)).toMatchObject({ calls: 2, pages: 2, rows: 0, outcome: { kind: "no-results" } });

    for (const [limit, limits] of [
      ["calls", { maxCalls: 1 }],
      ["pages", { maxPages: 1 }],
    ] as const) {
      const client = provider({ kind: "page", results: [], nextCursor: "more" });
      const partial = await runSearch({ ...request, ...limits }, client);
      expect(historyOf(partial)).toMatchObject({ calls: 1, pages: 1, rows: 0, outcome: { kind: "budget", limit } });
      expect(client.search).toHaveBeenCalledTimes(1);
    }
  });

  it("honors server hints and exponential backoff, resetting the retry count for each page", async () => {
    const sleep = vi.fn<SearchClock["sleep"]>(async () => {});
    const client = provider(
      { kind: "page", results: [record], nextCursor: "second" },
      { kind: "rate-limited", retryAfterMs: 800 },
      { kind: "transient" },
      { kind: "page", results: [], nextCursor: "third" },
      { kind: "rate-limited" },
      { kind: "page", results: [] },
    );
    const history = historyOf(await runSearch(request, client, { sleep }));
    expect(sleep.mock.calls).toEqual([[800], [500], [250]]);
    expect(client.search.mock.calls.map(([request]) => request.cursor))
      .toEqual([undefined, "second", "second", "second", "third", "third"]);
    expect(history).toMatchObject({ calls: 6, pages: 3, rows: 1, waitedMs: 1550, outcome: { kind: "complete" } });
  });

  it("stops rate-limit retries without waiting beyond the call or wait budget", async () => {
    const sleep = vi.fn<SearchClock["sleep"]>(async () => {});
    for (const limits of [{ maxCalls: 1 }, { maxWaitMs: 500 }, { maxRetries: 0 }]) {
      const client = provider({ kind: "rate-limited", retryAfterMs: 800 });
      expect(historyOf(await runSearch({ ...request, ...limits }, client, { sleep }))).toMatchObject({
        calls: 1, pages: 0, waitedMs: 0, outcome: { kind: "rate-limited", retryAfterMs: 800 },
      });
      expect(client.search).toHaveBeenCalledTimes(1);
    }
    expect(sleep).not.toHaveBeenCalled();
  });

  it("charges retries to the aggregate wait budget and retains complete pages on failure", async () => {
    const sleep = vi.fn<SearchClock["sleep"]>(async () => {});
    const client = provider(
      { kind: "page", results: [record], nextCursor: "second" },
      { kind: "rate-limited", retryAfterMs: 300 },
      { kind: "transient" },
    );
    expect(historyOf(await runSearch({ ...request, maxWaitMs: 750 }, client, { sleep }))).toMatchObject({
      calls: 3, pages: 1, rows: 1, waitedMs: 300, candidateUrls: [author], outcome: { kind: "transient" },
    });
    expect(sleep.mock.calls).toEqual([[300]]);
  });

  it("validates requests before spending provider calls", async () => {
    const client = provider();
    for (const input of [
      { ...request, query: " " },
      { ...request, maxCalls: 41 },
      { ...request, maxPages: 0 },
      { ...request, pageSize: 2.5 },
      { ...request, maxWaitMs: -1 },
      { ...request, headers: { authorization: "fixture-secret" } },
    ]) {
      expect(await runSearch(input, client)).toEqual({ error: "invalid-input", reason: "shape" });
    }
    expect(await runSearch(request, { ...client, id: " " })).toEqual({ error: "invalid-input", reason: "shape" });
    expect(client.search).not.toHaveBeenCalled();
  });

  it("classifies denied, unavailable and thrown failures without returning provider internals", async () => {
    for (const kind of ["denied", "unavailable"] as const) {
      const history = historyOf(await runSearch(request, provider({ kind })));
      expect(history).toMatchObject({ calls: 1, pages: 0, outcome: { kind } });
    }
    const client = provider();
    client.search.mockRejectedValueOnce(new Error("Authorization: Bearer fixture-secret"));
    const outcome = await runSearch(request, client);
    expect(historyOf(outcome)).toMatchObject({ calls: 1, pages: 0, outcome: { kind: "provider-error" } });
    expect(JSON.stringify(outcome)).not.toContain("fixture-secret");
  });

  it("rejects oversized, malformed and unsafe provider pages without returning their data", async () => {
    const malformed = {
      kind: "page",
      results: [{ ...record, debug: "fixture-secret" }],
    } as const;
    for (const [reply, reason] of [
      [{ kind: "page", results: [record, record, record, record] }, "shape"],
      [{ kind: "page", results: [record], nextCursor: " " }, "shape"],
      [malformed, "shape"],
      [{ kind: "page", results: [record, { ...record, url: author + "?token=fixture-secret" }] }, "url"],
    ] as const) {
      const outcome = await runSearch(request, provider(reply));
      expect(historyOf(outcome)).toMatchObject({
        calls: 1, pages: 0, rows: 0, candidateUrls: [], outcome: { kind: "invalid-response", reason },
      });
      expect(JSON.stringify(outcome)).not.toContain("fixture-secret");
    }
  });

  it("rejects a repeating cursor and preserves only prior accepted pages", async () => {
    const client = provider(
      { kind: "page", results: [record], nextCursor: "first" },
      { kind: "page", results: [], nextCursor: "second" },
      { kind: "page", results: [{ ...record, url: mirror }], nextCursor: "first" },
    );
    const history = historyOf(await runSearch(request, client));
    expect(history).toMatchObject({
      calls: 3, pages: 2, rows: 1, candidateUrls: [author],
      outcome: { kind: "invalid-response", reason: "cursor-loop" },
    });
  });
});
