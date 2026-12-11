import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { buildPolyglot } from "../onefile-core/src/polyglot.ts";

const fixtures = new URL("fixtures/", import.meta.url);
const phaseQueries = { "release-date": "first Fenpack release", "block-checksum": "checksum" };
export const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const plain = (text) => text.replace(/&#([0-9]+);/gu, (_, code) => String.fromCharCode(Number(code)));
const escapeHtml = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export async function loadFenpack() {
  const corpus = JSON.parse(await readFile(new URL("corpus.json", fixtures), "utf8"));
  const expected = JSON.parse(await readFile(new URL("expected.json", fixtures), "utf8"));
  const sources = new Map();
  for (const source of corpus.sources) {
    const path = fileURLToPath(new URL(source.file, fixtures));
    const bytes = await readFile(path);
    assert.equal(bytes.length, source.bytes, source.id);
    assert.equal(digest(bytes), source.sha256, source.id);
    assert.ok(!sources.has(source.id), source.id);
    sources.set(source.id, { ...source, path, url: `https://fenpack-${source.id}.example.com/notes` });
  }
  for (const edge of expected.evidence) {
    const source = sources.get(edge.source);
    const [start, end] = edge.byte_range;
    assert.ok(source && start >= 0 && end > start && end <= source.bytes, edge.source);
    assert.equal((await readFile(source.path)).subarray(start, end).toString("utf8"), edge.quote);
  }
  const [initial, resume] = corpus.phases;
  assert.deepEqual(initial.discover, resume.retain_unchanged);
  assert.deepEqual(resume.discover, expected.resume.new_sources);
  return { sources, expected, initial: initial.discover, expansion: resume.discover };
}

export async function stageArchive(source, parent) {
  const body = await readFile(source.path);
  assert.equal(digest(body), source.sha256);
  const [title, ...lines] = body.toString("utf8").trimEnd().split("\n").map(escapeHtml);
  const pageHtml = `<!doctype html><html lang="en"><head><title>${title}</title></head>` +
    `<body><article><h1>${title}</h1>${lines.map((line) => `<p>${line}</p>`).join("")}</article></body></html>`;
  const capturedAtMs = Date.parse(source.capture_date + "T00:00:00Z");
  const { fileBytes } = buildPolyglot({
    pageHtml, loaderSource: "", resources: [], unresolved: [], sourceUrl: source.url, capturedAtMs,
  });
  const archive = join(parent, source.id + ".u.zip.html");
  await writeFile(archive, fileBytes, { flag: "wx" });
  return { archive, capturedAtMs, raw: Buffer.from(fileBytes) };
}

export function cite(hit, relation) {
  const { sourceId, revisionId, derivativeId, rawSha256, sha256, startByte, endByte, passage } = hit;
  return { sourceId, revisionId, derivativeId, rawSha256, sha256, startByte, endByte, passage, relation };
}

export function readRange(hit) {
  const { derivativeId, startByte, endByte } = hit;
  return { derivativeId, startByte, endByte };
}

function summaryFor(sources, edges, id) {
  const distinct = new Set();
  const supporting = new Set();
  const opposing = new Set();
  for (const edge of edges) {
    const origin = sources.get(edge.source).origin;
    distinct.add(origin);
    (edge.relation === "supports" ? supporting : opposing).add(origin);
  }
  return { id, mechanicalIntegrity: "verified", semanticReview: "unreviewed", copyWitnessCoverage: "complete",
    distinctGroups: distinct.size, supportingGroups: supporting.size, opposingGroups: opposing.size };
}

export function fenpackJourney(fixture, report) {
  const { sources, expected, initial, expansion } = fixture;
  const ingested = new Map();
  const before = new Map();
  const lookup = new Map();
  const citationReads = new Map();
  const publications = [];
  const acquisition = { initial: [], replayControl: [], resumed: [] };

  async function importPhase(routes, ids, importId, duplicate = false) {
    const results = ids.map((id) => ({ url: sources.get(id).url, title: `Fenpack ${id}` }));
    if (duplicate) results.push({ ...results[0], url: results[0].url + "#second-sighting" });
    const input = { importId, query: `Fenpack ${importId}`, results };
    const receipt = await routes.both("import-search", input);
    assert.deepEqual(receipt, {
      importId, query: input.query, source: "host-agent", calls: 0, kind: "complete",
      candidates: ids.map((id, i) => ({ url: sources.get(id).url, sightings: Number(duplicate && i === 0) + 1 })),
    });
    assert.deepEqual(await routes.both("read-search", { importId }), receipt);
  }

  async function acquire(routes, ids, phase, parent) {
    await mkdir(parent);
    for (const [i, id] of ids.entries()) {
      assert.ok(!ingested.has(id), `Reacquisition of ${id}`);
      const source = sources.get(id);
      const { archive, capturedAtMs, raw } = await stageArchive(source, parent);
      const args = { archive, requestedUrl: source.url };
      const outcome = i % 2 === 0 ? await routes.cli("ingest-onefile", args) : await routes.mcp("ingest-onefile", args);
      acquisition[phase].push(id);
      assert.equal(outcome.revision.sourceUrl, source.url);
      assert.equal(outcome.revision.sha256, digest(raw));
      assert.equal(outcome.derivative.rawSha256, digest(raw));
      assert.equal(outcome.derivative.revisionId, outcome.revision.revisionId);
      assert.deepEqual(outcome.capture, {
        version: 1, requestedUrl: source.url, finalUrl: source.url, capturedAtMs,
        completeness: "unknown", unresolvedAtCapture: 0, deferredMedia: 0,
      });
      assert.deepEqual(await readFile(routes.blob(outcome.revision.sha256)), raw);
      const text = await readFile(routes.blob(outcome.derivative.sha256));
      assert.equal(digest(text), outcome.derivative.sha256);
      assert.ok(text.toString("utf8").split("\n").includes(`Captured at: ${new Date(capturedAtMs).toISOString()}`));
      ingested.set(id, outcome);
      if (phase === "initial" && i === 0) {
        assert.deepEqual(await routes.mcp("ingest-onefile", args), outcome);
        acquisition.replayControl.push(id);
      }
    }
    await rm(parent, { recursive: true });
  }

  async function reference(routes, edge, matches) {
    const { revision, derivative } = ingested.get(edge.source);
    const { derivativeId } = derivative;
    const hits = matches.filter((row) => row.derivativeId === derivativeId && plain(row.passage) === edge.quote);
    assert.equal(hits.length, 1, `Resolve exactly one canonical quote for ${edge.claim}/${edge.source}`);
    const [hit] = hits;
    assert.equal(hit.sourceId, revision.sourceId);
    assert.equal(hit.revisionId, revision.revisionId);
    assert.equal(hit.sourceUrl, revision.sourceUrl);
    assert.equal(hit.rawSha256, revision.sha256);
    assert.equal(hit.sha256, derivative.sha256);
    const body = await readFile(routes.blob(hit.sha256));
    assert.equal(digest(body), hit.sha256);
    assert.equal(body.subarray(hit.startByte, hit.endByte).toString("utf8"), hit.passage);
    assert.deepEqual(await routes.both("read", readRange(hit)), hit);
    citationReads.set(`${edge.claim}/${edge.source}`, hit);
    return cite(hit, edge.relation === "contradicts" ? "opposes" : "supports");
  }

  async function recordPublications(routes, ids) {
    for (const id of ids) {
      const source = sources.get(id);
      if (source.publication_date === null) continue;
      const { revision, derivative } = ingested.get(id);
      const queried = await routes.both("query", { text: "Published", derivativeId: derivative.derivativeId });
      assert.equal(queried.kind, "complete");
      const matches = queried.passages.filter(({ passage }) => plain(passage) === `Published: ${source.publication_date}`);
      assert.equal(matches.length, 1, id);
      const [hit] = matches;
      assert.equal(hit.revisionId, revision.revisionId);
      assert.equal(hit.sourceUrl, source.url);
      const evidence = readRange(hit);
      assert.deepEqual(await routes.both("read", evidence), hit);
      const input = { revisionId: revision.revisionId, publicationDate: source.publication_date, evidence };
      const receipt = await routes.both("record-publication-date", input);
      assert.deepEqual(receipt, { version: 2, kind: "source-asserted", semanticReview: "unreviewed", ...input });
      publications.push({ sourceUrl: hit.sourceUrl, ...receipt });
    }
  }

  async function query(routes, claimId) {
    const text = phaseQueries[claimId];
    const outcome = await routes.both("query", { text, limit: 20 });
    assert.equal(outcome.kind, "complete", text);
    assert.ok(outcome.passages.length > 0 && outcome.passages.length <= 20, text);
    return outcome.passages;
  }

  async function claim(routes, definition, matches, edges, id = definition.id) {
    const references = [];
    for (const edge of edges) references.push(await reference(routes, edge, matches));
    const input = { id, text: definition.text, eventDate: definition.event_dates?.[0] ?? null, references };
    const actual = await routes.both("claim", input);
    const wanted = summaryFor(sources, edges, id);
    assert.equal(actual.id, wanted.id);
    assert.equal(actual.mechanicalIntegrity, wanted.mechanicalIntegrity);
    assert.equal(actual.semanticReview, wanted.semanticReview);
    assert.equal(actual.copyWitnessCoverage, wanted.copyWitnessCoverage);
    assert.deepEqual(await routes.both("verify", { id }), actual);
    const rendered = await routes.both("export", { id });
    for (const [i, ref] of references.entries()) {
      const source = sources.get(edges[i].source);
      const capture = ingested.get(source.id).capture.capturedAtMs;
      const token = `revision="${ref.revisionId}" derivative="${ref.derivativeId}" raw-sha256=${ref.rawSha256} sha256=${ref.sha256} bytes=[${ref.startByte},${ref.endByte})`;
      const line = rendered.report.split("\n").find((row) => row.includes(token));
      assert.ok(line?.includes(`relation=${ref.relation} `), ref.derivativeId);
      const origin = line.match(/ origin=("(?:\\.|[^"\\])*") /u)?.[1];
      assert.equal(JSON.parse(origin), new URL(source.url).origin);
      assert.ok(line.includes(" copy-witness=verified "));
      assert.equal(JSON.parse(line.slice(line.indexOf(" passage=") + " passage=".length)), ref.passage);
      const timelineRow = rendered.timeline.split("\n").find((row) => row.includes(token));
      assert.ok(timelineRow?.includes(`event=${input.eventDate ?? "unknown"} `));
      // Onefile supplies capture evidence. This fixture supplies no separate retrieval observation.
      assert.ok(timelineRow.includes(" retrieval=unknown "));
      assert.ok(timelineRow.includes(` capture=${new Date(capture).toISOString()} `));
      const publication = source.publication_date;
      if (publication === null) {
        assert.ok(timelineRow.includes(" publication=unknown "));
      } else if (!timelineRow.includes(` publication=${publication} `)) {
        const blocker = "Export drops known, source-labeled publication days from timeline rows.";
        if (!report.blockers.includes(blocker)) report.blockers.push(blocker);
      }
    }
    return { input, actual, wanted, rendered };
  }

  return {
    async initial(routes, cwd) {
      await importPhase(routes, initial, "initial", true);
      await acquire(routes, initial, "initial", join(cwd, "initial-archives"));
      assert.deepEqual(await routes.both("query", { text: phaseQueries["release-date"] }), { kind: "index-missing" });
      const index = await routes.both("reindex", {});
      assert.equal(index.derivatives, initial.length);
      await recordPublications(routes, initial);
      report.verified.push("four local Onefile receipts preserve archive bytes and capture dates; host import and identical ingest replay deduplicate");

      for (const definition of expected.claims) {
        const hits = await query(routes, definition.id);
        lookup.set(definition.id, hits);
        const edges = expected.evidence.filter((edge) => edge.claim === definition.id && initial.includes(edge.source));
        before.set(definition.id, await claim(routes, definition, hits, edges));
      }
      const date = before.get("release-date");
      const { actual, wanted, rendered } = date;
      report.releaseGroups = { expected: wanted, observed: actual };
      const groupCountsMatch = actual.distinctGroups === wanted.distinctGroups &&
        actual.supportingGroups === wanted.supportingGroups && actual.opposingGroups === wanted.opposingGroups;
      const dateRows = rendered.report.split("\n").filter((line) => line.includes("relation="));
      const mirrorRows = expected.independence.same_origin.flat().map((id) =>
        dateRows.find((row) => row.includes(`source="${ingested.get(id).revision.sourceId}"`)));
      const mirrorGroups = mirrorRows.map((row) => row?.match(/copy-group="([^"]+)"/u)?.[1]);
      const [author, mirror] = expected.independence.same_origin[0];
      assert.equal(sources.get(author).sha256, sources.get(mirror).sha256);
      assert.notEqual(new URL(sources.get(author).url).origin, new URL(sources.get(mirror).url).origin);
      assert.notEqual(ingested.get(author).revision.sourceId, ingested.get(mirror).revision.sourceId);
      assert.notEqual(ingested.get(author).revision.sha256, ingested.get(mirror).revision.sha256);
      if (!groupCountsMatch || !mirrorGroups.every((group) => group && group === mirrorGroups[0])) {
        report.blockers.push("Distinct Onefile wrapper URLs keep the author and byte-identical mirror text in separate support groups.");
      } else {
        report.verified.push("verified full-prose copy evidence groups the author and mirror while preserving their distinct URLs");
      }
      assert.deepEqual(before.get("block-checksum").actual, before.get("block-checksum").wanted);
      const bounded = await routes.both("query", { text: phaseQueries["release-date"], limit: 1 });
      assert.deepEqual(bounded, { kind: "complete", passages: lookup.get("release-date").slice(0, 1) });
      const day = sources.get(author).publication_date;
      const authorHit = citationReads.get(`release-date/${author}`);
      assert.deepEqual(await routes.both("query", { text: phaseQueries["release-date"], sourceId: authorHit.sourceId,
        publication: { from: day, through: day }, limit: 1 }), {
        kind: "complete", passages: [authorHit],
        publicationCoverage: { scope: "known-publication-dates", undatedMatchingRevisionsExcluded: 0 },
      });
      const undatedSource = ingested.get("undated").revision.sourceId;
      assert.deepEqual(await routes.both("query", { text: phaseQueries["block-checksum"], sourceId: undatedSource,
        publication: { from: day }, limit: 1 }), {
        kind: "complete", passages: [],
        publicationCoverage: { scope: "known-publication-dates", undatedMatchingRevisionsExcluded: 1 },
      });
      report.verified.push("publication bounds select the proven source day and omit the undated source");
      report.verified.push("support and opposition resolve to the planted quotes and exact canonical UTF-8 ranges on both routes");
      report.verified.push("capture is labeled in the derivative and retrieval stays unknown without a separate observation");
    },

    async resume(routes, cwd) {
      const priorHits = [...citationReads.values()];
      await importPhase(routes, expansion, "resume");
      await acquire(routes, expansion, "resumed", join(cwd, "expansion-archives"));
      assert.deepEqual(acquisition.initial, initial);
      assert.deepEqual(acquisition.resumed, expansion);
      assert.deepEqual(await routes.both("query", { text: phaseQueries["release-date"] }), { kind: "index-stale" });
      const index = await routes.both("reindex", {});
      assert.equal(index.derivatives, initial.length + expansion.length);
      await recordPublications(routes, expansion);
      assert.deepEqual(await query(routes, "release-date"), lookup.get("release-date"));
      const expandedHits = await query(routes, "block-checksum");
      const definition = expected.claims.find(({ id }) => id === "block-checksum");
      const edges = expected.evidence.filter((edge) => edge.claim === definition.id);
      const expanded = await claim(routes, definition, expandedHits, edges, "block-checksum-expanded");
      assert.deepEqual(expanded.actual, expanded.wanted);
      assert.deepEqual(expanded.input.references.slice(0, -1), before.get(definition.id).input.references);
      assert.equal(expanded.input.references.at(-1).derivativeId, ingested.get(expansion[0]).derivative.derivativeId);
      for (const hit of priorHits) assert.deepEqual(await routes.both("read", readRange(hit)), hit);
      for (const [id, old] of before) {
        assert.deepEqual(await routes.both("verify", { id }), old.actual);
        assert.deepEqual(await routes.both("export", { id }), old.rendered);
      }
      const checksum = before.get("block-checksum").input;
      const wrong = { ...checksum, id: "stale-locator", references: [{ ...checksum.references[0], sha256: "f".repeat(64) }] };
      assert.equal((await routes.both("claim", wrong, 1)).code, "evidence-invalid");
      assert.equal((await routes.both("verify", { id: wrong.id }, 1)).code, "record-not-found");
      const blob = routes.blob(checksum.references[0].sha256);
      await rename(blob, blob + ".staged");
      assert.equal((await routes.both("verify", { id: checksum.id }, 1)).code, "evidence-invalid");
      await writeFile(blob, "altered synthetic passage");
      assert.equal((await routes.both("verify", { id: checksum.id }, 1)).code, "evidence-invalid");
      await rename(blob + ".staged", blob);
      const cache = new DatabaseSync(join(cwd, "packet", "index.sqlite"));
      try {
        assert.ok(cache.prepare("DELETE FROM passages").run().changes > 0);
      } finally {
        cache.close();
      }
      const damaged = await routes.bothOutcomes("query", { text: phaseQueries["release-date"] });
      if (damaged.ok) {
        assert.deepEqual(damaged.result, { kind: "index-stale" });
      } else {
        assert.equal(damaged.error.kind, "execution");
        assert.equal(damaged.error.code, "packet-io");
      }
      report.falseEmptyCheck = damaged.ok ? damaged.result.kind : damaged.error.code;
      assert.deepEqual(await routes.both("reindex", {}), index);
      assert.deepEqual(await query(routes, "release-date"), lookup.get("release-date"));
      report.acquisition = acquisition;
      report.publications = publications;
      report.citations = [...before.values(), expanded].map(({ input }) => ({
        claim: input.id,
        references: input.references.map((ref) => ({
          ...ref,
          sourceUrl: [...citationReads.values()].find(({ derivativeId }) => derivativeId === ref.derivativeId).sourceUrl,
        })),
      }));
      report.expandedChecksumGroups = expanded.actual;
      report.verified.push("move and resume acquire only the expansion; prior locator bytes and exports remain identical after index rebuild");
      report.verified.push("both routes reject stale locators, missing and changed derivatives, and a false-empty disposable index");
      return [...before.keys(), expanded.input.id];
    },
  };
}
