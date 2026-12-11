import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createPacket } from "../src/packet.ts";
import { readSourcePublicationDate, recordSourcePublicationDate } from "../src/store/publication-dates.ts";
import { querySourceIndex, rebuildSourceIndex } from "../src/store/source-index.ts";
import { archiveSourceDerivative, archiveSourceRevision, readSourceDerivativePassage } from "../src/store/source-revisions.ts";

let scratch: string;
let packet: string;
const coverage = (undatedMatchingRevisionsExcluded: number) => ({
  publicationCoverage: { scope: "known-publication-dates", undatedMatchingRevisionsExcluded },
});

beforeEach(async () => {
  await mkdir(".work", { recursive: true });
  scratch = await realpath(await mkdtemp(".work/research-publication-dates-"));
  packet = join(scratch, "packet");
  await createPacket(packet, "Find sources by publication day");
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

async function source(slug: string, metadata: string, ending = "\n") {
  const bytes = Buffer.from("Bzip evidence.\n" + metadata + ending);
  const revision = await archiveSourceRevision(packet, {
    sourceUrl: "https://example.test/" + slug, bytes: Buffer.concat([Buffer.from([0xff, 0]), bytes]),
  });
  const derivative = await archiveSourceDerivative(packet, {
    revisionId: revision.revisionId, rawSha256: revision.sha256, bytes,
    expectedSha256: createHash("sha256").update(bytes).digest("hex"),
    extractor: { name: "fixture", version: "1" },
  });
  const quote = (text: string) => {
    const startByte = bytes.indexOf(text);
    if (startByte < 0) throw new Error("Missing fixture quote");
    return { derivativeId: derivative.derivativeId, startByte, endByte: startByte + Buffer.byteLength(text) };
  };
  return { revision, quote, derivative };
}

it("adds one verified date to a moved legacy packet without changing locators or requiring reindex", async () => {
  const line = "Published&#58; 2000&#45;02&#45;29";
  const archived = await source("article", line + "\nCaptured at: 2026-12-11\nTopic event: 1996-07-18");
  const { revisionId } = archived.revision;
  const captures = join(packet, "sources", "captures");
  await mkdir(captures);
  const captureReceipt = join(captures, archived.derivative.derivativeId + ".json");
  const receipt = JSON.stringify({
    version: 1, requestedUrl: null, finalUrl: archived.revision.sourceUrl,
    capturedAtMs: 1796947200000, completeness: "unknown", unresolvedAtCapture: null, deferredMedia: 0,
  }) + "\n";
  await writeFile(captureReceipt, receipt);
  await rebuildSourceIndex(packet);
  const before = await querySourceIndex(packet, { text: "bzip" });
  expect(before).toMatchObject({ kind: "complete", passages: [{ revisionId }] });
  const oldIndex = await readFile(join(packet, "index.sqlite"));
  const originalRevision = await readFile(join(packet, "sources", "revisions", revisionId + ".json"));
  const capture = archived.quote("Captured at: 2026-12-11");
  const event = archived.quote("Topic event: 1996-07-18");
  await expect(recordSourcePublicationDate(packet, {
    revisionId, publicationDate: "2026-12-11", evidence: capture,
  })).rejects.toThrow(/explicitly label/);
  await expect(recordSourcePublicationDate(packet, {
    revisionId, publicationDate: "1996-07-18", evidence: event,
  })).rejects.toThrow(/explicitly label/);
  expect(await readSourcePublicationDate(packet, revisionId)).toBeNull();
  expect(await querySourceIndex(packet, { text: "bzip" }, { from: "1996-01-01" })).toEqual({
    kind: "complete", passages: [], ...coverage(1),
  });

  const moved = join(scratch, "moved");
  await rename(packet, moved);
  const input = { revisionId, publicationDate: "2000-02-29", evidence: archived.quote(line) };
  const record = await recordSourcePublicationDate(moved, input);
  expect(record).toMatchObject({ kind: "source-asserted", semanticReview: "unreviewed" });
  expect(await recordSourcePublicationDate(moved, input)).toEqual(record);
  expect(await readSourcePublicationDate(moved, revisionId)).toEqual(record);
  expect(await readSourceDerivativePassage(moved, input.evidence)).toMatchObject({ revisionId, passage: line });
  expect(await readFile(join(moved, "index.sqlite"))).toEqual(oldIndex);
  expect(await readFile(join(moved, "sources", "revisions", revisionId + ".json"))).toEqual(originalRevision);
  expect(await readFile(join(moved, "sources", "captures", archived.derivative.derivativeId + ".json"), "utf8")).toBe(receipt);
  expect(await querySourceIndex(moved, { text: "bzip" }, { from: "2000-02-29", through: "2000-02-29" }))
    .toEqual({ ...before, ...coverage(0) });
  expect(await querySourceIndex(moved, { text: "bzip" }, { through: "2000-02-28" })).toEqual({
    kind: "complete", passages: [], ...coverage(0),
  });
  await rebuildSourceIndex(moved);
  expect(await querySourceIndex(moved, { text: "bzip" }, { from: "2000-02-29" })).toEqual({ ...before, ...coverage(0) });
});

it("combines source and publication filters before applying the result limit", async () => {
  const line = '"datePublished": "2020-01-01"';
  const a = await source("same-source", "Published: 1999-01-01");
  const b = await source("same-source", line);
  const undated = await source("same-source", "Captured at: 2020-01-01\nBzip evidence again.");
  const other = await source("other-source", line);
  await rebuildSourceIndex(packet);
  const initial = await querySourceIndex(packet, { text: "bzip", sourceId: a.revision.sourceId });
  if (initial.kind !== "complete") throw new Error("Missing fixture index");
  expect(initial.passages).toHaveLength(4);
  expect(initial.passages.filter(({ revisionId }) => revisionId === undated.revision.revisionId)).toHaveLength(2);

  // Pick an eligible result below the first rank to prove that LIMIT does not run before the date filter.
  const eligible = initial.passages[0]?.revisionId === b.revision.revisionId ? a : b;
  const date = eligible === a ? "1999-01-01" : "2020-01-01";
  const proof = eligible === a ? eligible.quote("Published: 1999-01-01") : eligible.quote(line);
  await recordSourcePublicationDate(packet, { revisionId: eligible.revision.revisionId, publicationDate: date, evidence: proof });
  await recordSourcePublicationDate(packet, {
    revisionId: other.revision.revisionId, publicationDate: "2020-01-01", evidence: other.quote(line),
  });
  expect(await readSourcePublicationDate(packet, undated.revision.revisionId)).toBeNull();
  const match = initial.passages.find(({ revisionId }) => revisionId === eligible.revision.revisionId);
  expect(match).toBeDefined();
  expect(await querySourceIndex(packet, { text: "bzip", sourceId: a.revision.sourceId, limit: 1 },
    { from: date, through: date })).toEqual({ kind: "complete", passages: [match], ...coverage(2) });
  expect(await querySourceIndex(packet, { text: "absent", sourceId: a.revision.sourceId }, { from: date }))
    .toEqual({ kind: "complete", passages: [], ...coverage(0) });
  expect(await querySourceIndex(packet, { text: "bzip", sourceId: a.revision.sourceId })).toEqual(initial);
});

it("rejects malformed and inverted bounds before opening a packet", async () => {
  const missing = join(scratch, "not-a-packet");
  for (const bounds of [{}, { from: "2025-02-29" }, { through: "2025-01" },
    { from: "2025-01-01T00:00:00Z" }, { from: "2020-01-02", through: "2020-01-01" }]) {
    await expect(querySourceIndex(missing, { text: "bzip" }, bounds)).rejects.toThrow(/Invalid publication date filter/);
  }
});

const qualifiedDay = "Published: 2001-07-18 is incorrect; the actual publication date is unknown.";

it.each([
  ["whole qualified line", qualifiedDay, qualifiedDay, /explicitly label/u],
  ["prefix hiding the qualifier", qualifiedDay, "Published: 2001-07-18", /complete source line/u],
  ["suffix hiding the qualifier", "Correction: Published: 2001-07-18", "Published: 2001-07-18", /complete source line/u],
])("leaves publication unknown for a %s", async (_description, text, quote, error) => {
  const archived = await source("qualified", text);
  const revisionId = archived.revision.revisionId;
  const assertion = { revisionId, publicationDate: "2001-07-18", evidence: archived.quote(quote) };
  await expect(recordSourcePublicationDate(packet, assertion)).rejects.toThrow(error);
  expect(await readSourcePublicationDate(packet, revisionId)).toBeNull();
  await rebuildSourceIndex(packet);
  expect(await querySourceIndex(packet, { text: "bzip" })).toMatchObject({
    kind: "complete", passages: [{ revisionId }],
  });
  expect(await querySourceIndex(packet, { text: "bzip" }, { from: "2001-07-18" }))
    .toEqual({ kind: "complete", passages: [], ...coverage(1) });

  const dates = join(packet, "sources", "publication-dates");
  await mkdir(dates);
  const stored = join(dates, revisionId + ".json");
  await writeFile(stored, JSON.stringify({ version: 1, ...assertion }) + "\n");
  await expect(querySourceIndex(packet, { text: "bzip" }, { from: "2001-07-18" })).rejects.toThrow();
  await writeFile(stored, JSON.stringify({
    version: 2, kind: "source-asserted", semanticReview: "unreviewed", ...assertion,
  }) + "\n");
  await expect(readSourcePublicationDate(packet, revisionId)).rejects.toThrow(error);
  await expect(querySourceIndex(packet, { text: "bzip" }, { from: "2001-07-18" })).rejects.toThrow(error);
});

it.each([
  "Published on 2000-10-01",
  "Publication date: unknown",
  '"datePublished": "2001-07-18"',
])("rejects another publication observation in the same derivative (%s)", async (other) => {
  const line = "Published: 2001-07-18";
  const archived = await source("ambiguous", line + "\n" + other);
  const revisionId = archived.revision.revisionId;
  await expect(recordSourcePublicationDate(packet, {
    revisionId, publicationDate: "2001-07-18", evidence: archived.quote(line),
  })).rejects.toThrow(/Multiple publication date observations/);
  expect(await readSourcePublicationDate(packet, revisionId)).toBeNull();
});

it.each([
  '"datePublished": "2001-07-18',
  '"datePublished": "2001-07-18", "datePublished": "2000-10-01"',
  "Published: 2001-07-18 (approximate)",
])("rejects malformed or qualified metadata (%s)", async (line) => {
  const archived = await source("ambiguous", line);
  await expect(recordSourcePublicationDate(packet, {
    revisionId: archived.revision.revisionId, publicationDate: "2001-07-18", evidence: archived.quote(line),
  })).rejects.toThrow(/explicitly label/);
});

it.each([
  ["CRLF", "Published on 2001-07-18", "\r\n"],
  ["EOF", '"datePublished": "2001-07-18",', ""],
])("accepts an exact publication declaration at %s", async (_description, line, ending) => {
  const archived = await source("exact", line, ending);
  await expect(recordSourcePublicationDate(packet, {
    revisionId: archived.revision.revisionId, publicationDate: "2001-07-18", evidence: archived.quote(line),
  })).resolves.toMatchObject({ kind: "source-asserted", semanticReview: "unreviewed" });
});

it("rejects a wrong revision or altered assertion and supports an identical concurrent write", async () => {
  const a = await source("archive", "Published: 2001-07-18");
  const b = await source("other", "Published: 2001-07-18");
  const { revisionId } = a.revision;
  const first = { revisionId, publicationDate: "2001-07-18", evidence: a.quote("Published: 2001-07-18") };
  await expect(recordSourcePublicationDate(packet, { ...first, evidence: b.quote("Published: 2001-07-18") }))
    .rejects.toThrow(/same raw revision/);
  await expect(recordSourcePublicationDate(packet, { ...first, publicationDate: "2001-07-19" }))
    .rejects.toThrow(/explicitly label/);
  const outcomes = await Promise.all([recordSourcePublicationDate(packet, first), recordSourcePublicationDate(packet, first)]);
  expect(outcomes[0]).toEqual(outcomes[1]);
  const record = await readSourcePublicationDate(packet, revisionId);
  if (record === null) throw new Error("Missing winner");
  const stored = join(packet, "sources", "publication-dates", revisionId + ".json");
  const original = await readFile(stored);
  await rebuildSourceIndex(packet);
  // A different but valid day would remove this source from the query, even though its proof still quotes the old date.
  await writeFile(stored, JSON.stringify({ ...record, publicationDate: "2002-07-18" }) + "\n");
  await expect(readSourcePublicationDate(packet, revisionId)).rejects.toThrow(/explicitly label/);
  await expect(querySourceIndex(packet, { text: "bzip" }, { through: "2001-12-31" })).rejects.toThrow(/explicitly label/);
  await writeFile(stored, original);
  expect(await readSourcePublicationDate(packet, revisionId)).toEqual(record);
});

it("never reports a dated no-match when the cache omits an eligible passage", async () => {
  const line = "Publication date: 2003-09-21";
  const dated = await source("archive", line);
  await recordSourcePublicationDate(packet, {
    revisionId: dated.revision.revisionId, publicationDate: "2003-09-21", evidence: dated.quote(line),
  });
  await rebuildSourceIndex(packet);
  const input = { text: "bzip" };
  const bounds = { through: "2003-09-21" };
  const before = await querySourceIndex(packet, input, bounds);
  expect(before).toMatchObject({ kind: "complete", passages: [{ revisionId: dated.revision.revisionId }] });
  const database = new DatabaseSync(join(packet, "index.sqlite"));
  try {
    expect(database.prepare("DELETE FROM passages WHERE body = ?").run("Bzip evidence.").changes).toBe(1);
  } finally {
    database.close();
  }
  await expect(querySourceIndex(packet, input, bounds)).rejects.toThrow(/coverage differs/);
  await rebuildSourceIndex(packet);
  expect(await querySourceIndex(packet, input, bounds)).toEqual(before);
});
