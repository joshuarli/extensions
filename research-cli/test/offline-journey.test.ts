import { execFile } from "node:child_process";
import { existsSync, watch } from "node:fs";
import { createHash } from "node:crypto";
import { cp, mkdtemp, readFile, readdir, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Schema } from "effect";
import { expect, it } from "vitest";
import { buildStoredZip } from "../../onefile-core/src/zip.ts";
import { buildEvidenceDerivative } from "../../research-acquire/src/evidence-derivative.ts";
import { writeCaptureReceipt } from "../../research-core/src/content-copy.ts";
import { IngestResult } from "../../research-core/src/offline-acquire.ts";
import { Passage, Report } from "../../research-core/src/offline-evidence.ts";
import { writeRecord } from "../../research-core/src/offline-records.ts";
import { INITIAL_PACKET_VIEWS, PACKET_LAYOUT } from "../../research-core/src/packet.ts";
import { archiveSourceDerivative, archiveSourceRevision } from "../../research-core/src/store/source-revisions.ts";

const run = promisify(execFile);
const cli = fileURLToPath(new URL("../../cli/src/cli.ts", import.meta.url));
const server = fileURLToPath(new URL("../../research-mcp/src/stdio.ts", import.meta.url));
const onefileFixture = process.env["R6_ONEFILE_FIXTURE"];
const defuddle = process.env["RESEARCH_DEFUDDLE"];
const defuddleSha256 = process.env["RESEARCH_DEFUDDLE_SHA256"];
const configured = [onefileFixture, defuddle, defuddleSha256].some((value) => value !== undefined);
const fixtureSha256 = "720fbe11974ff2036a8de9f4f1c9d0adfd257a828b1093d45dbf699ea053bdd4";
const deadline = { timeout: 10_000 };

function object(input: unknown): Record<string, unknown> {
  if (input === null || typeof input !== "object" || Array.isArray(input)) throw new Error("Expected an object");
  return input as Record<string, unknown>;
}

async function journey(root: string, env: Record<string, string>, prove: (tools: {
  cli: (name: string, input: object, exit?: number) => Promise<unknown>;
  cliFlags: (name: string, args: string[], exit?: number) => Promise<unknown>;
  observeCli: (name: string, args: string[]) => Promise<{ code: unknown; outcome: Record<string, unknown> }>;
  mcp: (name: string, input: Record<string, unknown>, error?: boolean) => Promise<unknown>;
  restart: () => Promise<void>;
}) => Promise<void>, serverPreload?: string) {
  const diagnostics: string[] = [];
  const protocol: Error[] = [];
  let client: Client | undefined;

  async function restart() {
    await client?.close();
    client = new Client({ name: "offline-research-replay", version: "1.0.0" });
    client.onerror = (error) => { protocol.push(error); };
    const transport = new StdioClientTransport({
      command: process.execPath, args: serverPreload ? ["--import", serverPreload, server] : [server],
      cwd: root, stderr: "pipe", env: { HOME: root, TMPDIR: root, ...env },
    });
    transport.stderr?.on("data", (chunk: Buffer) => { diagnostics.push(chunk.toString()); });
    await client.connect(transport, deadline);
  }

  async function observeCli(name: string, args: string[]) {
    const { stdout, stderr, code } = await run(process.execPath, [cli, "research", name, ...args], {
      cwd: root, env: { HOME: root, TMPDIR: root, ...env }, ...deadline,
    }).then(({ stdout, stderr }) => ({ stdout, stderr, code: 0 }), (error: unknown) => {
      const failure = object(error);
      if (typeof failure["stdout"] !== "string" || typeof failure["stderr"] !== "string") throw error;
      return { stdout: failure["stdout"], stderr: failure["stderr"], code: failure["code"] };
    });
    if (code === 0) expect(stderr).toBe("");
    else expect(stderr).toMatch(/^dl research[^\n]*: /);
    const lines = stdout.trimEnd().split("\n");
    expect(lines).toHaveLength(1);
    const outcome = object(JSON.parse(lines[0]!));
    expect(outcome["ok"]).toBe(code === 0);
    return { code, outcome };
  }

  async function cliFlags(name: string, args: string[], exit = 0) {
    const { code, outcome } = await observeCli(name, args);
    expect(code, JSON.stringify(outcome)).toBe(exit);
    return outcome[exit === 0 ? "result" : "error"];
  }

  try {
    await restart();
    await prove({
      cli: (name, input, exit) => cliFlags(name, ["--input-json", JSON.stringify(input)], exit),
      cliFlags,
      observeCli,
      mcp: async (name, input, error = false) => {
        if (client === undefined) throw new Error("MCP client is unavailable");
        const result = await client.callTool({ name, arguments: input }, undefined, deadline);
        expect(result["isError"], `${name}: ${JSON.stringify(result["structuredContent"])}`).toBe(error);
        const outcome = object(result["structuredContent"]);
        expect(result["content"]).toEqual([{ type: "text", text: JSON.stringify(outcome) }]);
        expect(outcome["ok"]).toBe(!error);
        return outcome[error ? "error" : "result"];
      },
      restart,
    });
  } finally {
    await client?.close();
    expect(diagnostics).toEqual([]);
    expect(protocol).toEqual([]);
  }
}

function citation(passage: typeof Passage.Type, relation: "supports" | "opposes") {
  const { sourceId, revisionId, derivativeId, rawSha256, sha256, startByte, endByte, passage: quote } = passage;
  return { sourceId, revisionId, derivativeId, rawSha256, sha256, startByte, endByte, passage: quote, relation };
}

it("declares live browser, PDF and provider capabilities unavailable on both transports", { timeout: 15_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "research-offline-gates-"));
  try {
    await journey(root, {}, async (tools) => {
      for (const [name, input] of [
        ["fetch", { directory: "packet", url: "https://example.com/report.pdf" }],
        ["search", { directory: "packet", query: "release chronology" }],
      ] as const) {
        const error = await tools.mcp(name, input, true);
        expect(error).toMatchObject({ kind: "execution", code: "capability-unavailable" });
        expect(await tools.cli(name, input, 1)).toEqual(error);
      }
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.skipIf(!configured)("replays real Onefile and Defuddle evidence through CLI and SDK stdio MCP", { timeout: 60_000 }, async () => {
  if (!onefileFixture || !defuddle || !defuddleSha256) {
    throw new Error("Set the R6 fixture path and the Defuddle executable path and approved SHA-256 pin");
  }
  const env = {
    RESEARCH_DEFUDDLE: defuddle, RESEARCH_DEFUDDLE_SHA256: defuddleSha256,
  };
  const root = await mkdtemp(join(tmpdir(), "research-offline-journey-"));
  const directory = join(root, "packet");
  try {
    const fixture = await readFile(onefileFixture);
    expect(createHash("sha256").update(fixture).digest("hex")).toBe(fixtureSha256);
    const prefix = Buffer.from(
      "<!doctype html><html><head><title>Counterexample notes</title></head><body><article>" +
      "<h1>Counterexample notes on relative resource references</h1>" +
      "<p>The counterexample concludes that relative resource references are not preserved in this recording. " +
      "Its author performed a separate review of the archived article and found that the earlier description did not hold for the sample. " +
      "The result is limited to this example and does not support a claim about all versions or all captures.</p>" +
      "<p>This separate record reports counterevidence for the archived notes. It preserves the relevant passage in a local copy so that both interpretations can be checked against the exact words in the original articles.</p>" +
      '<script>ARCHIVED_ACTIVE_MARKER</script></article>' +
      '<script id="onefile-metadata" type="application/json">{}</script></body></html><!--',
    );
    const capturedAtMs = 1_770_000_000_000;
    // A legacy capture with no unresolved-resource record must remain unknown.
    async function writeLegacyOnefile(path: string, sourceUrl: string) {
      const metadata = Buffer.from(JSON.stringify({
        capturedAtMs, sourceUrl, prefixLength: prefix.length, entries: [],
      }));
      const zip = buildStoredZip({
        archiveStartOffset: prefix.length, files: [{ name: "metadata.json", data: metadata, modifiedMs: capturedAtMs }],
      });
      await writeFile(path, Buffer.concat([prefix, zip, Buffer.from("-->")]));
    }
    const contraryPath = join(root, "contrary.u.zip.html");
    const invalidProvenance = join(root, "invalid.u.zip.html");
    await writeLegacyOnefile(contraryPath, "https://notes.example.com/contrary");
    await writeLegacyOnefile(invalidProvenance, "https://notes.example.com/contrary?token=fixture-marker");

    await journey(root, env, async (tools) => {
      const packet = await tools.cli("init", { directory, question: "Are relative resource references preserved?" });
      expect(await tools.mcp("status", { directory })).toEqual(packet);
      const imported = { directory, importId: "field-notes", query: "relative resource references",
        results: [{ title: "Possible counterexample", url: "https://notes.example.com/contrary#lead" }] };
      const summary = await tools.cli("import-search", imported);
      expect(summary).toEqual({ importId: "field-notes", query: imported.query, source: "host-agent", calls: 0,
        kind: "complete", candidates: [{ url: "https://notes.example.com/contrary", sightings: 1 }] });
      expect(await tools.mcp("import-search", imported)).toEqual(summary);
      expect(await tools.mcp("import-search", { ...imported, importId: "rejected",
        results: [{ title: "Fixture", url: "https://example.com/?token=fixture-marker" }] }, true))
        .toMatchObject({ kind: "usage", code: "invalid-input" });
      expect(await tools.mcp("read-search", { directory, importId: "rejected" }, true))
        .toMatchObject({ code: "record-not-found" });

      const archive = { directory, archive: onefileFixture };
      expect(await tools.mcp("ingest-onefile", { ...archive, requestedUrl: "https://example.com/?token=fixture-marker" }, true))
        .toMatchObject({ kind: "usage", code: "invalid-input" });
      expect(await tools.mcp("ingest-onefile", { directory, archive: invalidProvenance }, true))
        .toMatchObject({ kind: "execution", code: "artifact-invalid" });
      const support = Schema.decodeUnknownSync(IngestResult)(await tools.cli("ingest-onefile", archive));
      expect(await tools.mcp("ingest-onefile", archive)).toEqual(support);
      expect(support.capture).toMatchObject({ completeness: "unknown", unresolvedAtCapture: 1, deferredMedia: 2 });
      expect(support.revision.sha256).toBe(fixtureSha256);
      expect(support.derivative.rawSha256).toBe(fixtureSha256);
      expect(support.derivative.extractor).toEqual({ name: "defuddle-linkedom-v1", version: defuddleSha256 });
      expect(support.derivative.sha256).not.toBe(fixtureSha256);
      const blob = join(directory, "sources", "blobs", fixtureSha256);
      expect(await readFile(blob)).toEqual(fixture);

      const opposing = Schema.decodeUnknownSync(IngestResult)(
        await tools.mcp("ingest-onefile", { directory, archive: contraryPath }),
      );
      expect(opposing.capture).toMatchObject({ completeness: "unknown", unresolvedAtCapture: null });
      const query = { directory, text: "relative resource references" };
      expect(await tools.mcp("query", query)).toEqual({ kind: "index-missing" });
      const index = await tools.cli("reindex", { directory });
      expect(index).toMatchObject({ derivatives: 2 });
      expect(await tools.mcp("reindex", { directory })).toEqual(index);
      const matched = object(await tools.mcp("query", query));
      expect(await tools.cli("query", query)).toEqual(matched);
      expect(matched["kind"]).toBe("complete");
      const hits = Schema.decodeUnknownSync(Schema.Array(Passage))(matched["passages"]);
      const supports = hits.find((row) => row.derivativeId === support.derivative.derivativeId);
      const opposes = hits.find((row) => row.derivativeId === opposing.derivative.derivativeId && row.passage.includes("not preserved"));
      if (!supports || !opposes) throw new Error("Expected both canonical passages");
      const locator = { directory, derivativeId: supports.derivativeId,
        startByte: supports.startByte, endByte: supports.endByte };
      expect(await tools.cli("read", locator)).toEqual(supports);
      expect(await tools.mcp("read", locator)).toEqual(supports);
      expect(await tools.mcp("query", { directory, text: "unmatched phoneme" }))
        .toEqual({ kind: "complete", passages: [] });

      const claim = { directory, id: "archive-notes", text: "Relative resource references are preserved.",
        eventDate: null, references: [citation(supports, "supports"), citation(opposes, "opposes")] };
      expect(await tools.mcp("claim", { ...claim, id: "stale", references: [
        { ...claim.references[0], sha256: "f".repeat(64) },
      ] }, true)).toMatchObject({ code: "evidence-invalid" });
      const verified = await tools.mcp("claim", claim);
      expect(verified).toEqual({ id: "archive-notes", mechanicalIntegrity: "verified", semanticReview: "unreviewed",
        copyWitnessCoverage: "complete", distinctGroups: 2, supportingGroups: 1, opposingGroups: 1 });

      expect(await tools.cli("claim", claim)).toEqual(verified);
      await tools.restart();
      const recorded = { directory, importId: "field-notes" };
      expect(await tools.mcp("read-search", recorded)).toEqual(summary);
      expect(await tools.cli("read-search", recorded)).toEqual(summary);
      expect(await tools.cli("verify", { directory, id: claim.id })).toEqual(verified);
      expect(await tools.mcp("verify", { directory, id: claim.id })).toEqual(verified);
      const exported = Schema.decodeUnknownSync(Report)(await tools.cli("export", { directory, id: claim.id }));
      expect(await tools.mcp("export", { directory, id: claim.id })).toEqual(exported);
      expect(exported.report).toContain("relation=supports");
      expect(exported.report).toContain("relation=opposes");
      expect(exported.report).toContain("semantic review unreviewed");
      expect(exported.report).not.toContain("ARCHIVED_ACTIVE_MARKER");
      expect(exported.timeline).toContain("event=unknown");
      expect(exported.timeline).toContain(`retrieval=unknown capture=${new Date(capturedAtMs).toISOString()}`);

      await writeFile(join(directory, "sources", "blobs", opposing.derivative.sha256), "tampered");
      expect(await tools.mcp("verify", { directory, id: claim.id }, true)).toMatchObject({ code: "evidence-invalid" });
      expect(await tools.mcp("export", { directory, id: claim.id }, true)).toMatchObject({ code: "evidence-invalid" });
    });
    await journey(root, { ...env, RESEARCH_DEFUDDLE_SHA256: "0".repeat(64) }, async (tools) => {
      const input = { directory, archive: onefileFixture };
      const refused = await tools.cli("ingest-onefile", input, 1);
      expect(refused).toMatchObject({ code: "capability-unavailable", message: expect.stringMatching(/Defuddle.*approved/u) });
      expect(await tools.mcp("ingest-onefile", input, true)).toEqual(refused);
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function seedPassage(directory: string, name: string, text: string) {
  const bytes = Buffer.from(text);
  const revision = await archiveSourceRevision(directory, {
    sourceUrl: `https://example.com/${name}`, bytes: Buffer.from(`Raw fixture: ${text}`),
  });
  return archiveSourceDerivative(directory, {
    revisionId: revision.revisionId, rawSha256: revision.sha256, bytes,
    expectedSha256: createHash("sha256").update(bytes).digest("hex"), extractor: { name: "view-test", version: "1" },
  });
}

async function viewContents(directory: string) {
  return {
    report: await readFile(join(directory, PACKET_LAYOUT.report), "utf8"),
    timeline: await readFile(join(directory, PACKET_LAYOUT.timeline), "utf8"),
  };
}

it("groups verified full-prose copies and fails closed on damaged receipts over both transports", { timeout: 30_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "research-copy-journey-"));
  const directory = join(root, "packet");
  const quote = "The author describes an earlier release.";
  async function seedCapture(name: string, legacy = false) {
    const finalUrl = `https://${name}.example.com/notes`;
    const { markdown, provenance, contentCopy } = await buildEvidenceDerivative({
      provenance: { requestedUrl: null, finalUrl, capturedAtMs: 1_770_000_000_000 },
      localizedMedia: [], deferredResources: [],
    }, { title: name, text: quote, media: [] });
    if (contentCopy === null) throw new Error("Expected a full-prose witness");
    const revision = await archiveSourceRevision(directory, { sourceUrl: finalUrl, bytes: Buffer.from(name) });
    const bytes = Buffer.from(markdown);
    const derivative = await archiveSourceDerivative(directory, {
      revisionId: revision.revisionId, rawSha256: revision.sha256, bytes,
      expectedSha256: createHash("sha256").update(bytes).digest("hex"),
      extractor: { name: "defuddle-pandoc", version: "fixture" },
    });
    const receipt = { version: 1 as const, ...provenance, completeness: "unknown" as const,
      unresolvedAtCapture: 0, deferredMedia: 0 };
    if (legacy) await writeRecord(directory, "captures", derivative.derivativeId, receipt);
    else await writeCaptureReceipt(directory, derivative, receipt, contentCopy);
    const { sourceId, revisionId, derivativeId, rawSha256, sha256 } = derivative;
    const path = join(directory, "sources", "captures", derivativeId + ".json");
    return { path, ref: { sourceId, revisionId, derivativeId, rawSha256, sha256,
      passage: bytes.subarray(contentCopy.startByte, contentCopy.endByte).toString("utf8"),
      startByte: contentCopy.startByte, endByte: contentCopy.endByte, relation: "supports" } };
  }
  try {
    await journey(root, {}, async (tools) => {
      await tools.cli("init", { directory, question: "How many copies support the release date?" });
      const [author, mirror, legacy] = await Promise.all([seedCapture("author"), seedCapture("mirror"), seedCapture("legacy", true)]);
      expect(mirror.ref.rawSha256).not.toEqual(author.ref.rawSha256);
      expect(mirror.ref.sha256).not.toEqual(author.ref.sha256);
      const claim = { directory, id: "release", text: quote, eventDate: null, references: [author.ref, mirror.ref] };
      const summary = await tools.cli("claim", claim);
      expect(summary).toMatchObject({ distinctGroups: 1, supportingGroups: 1, copyWitnessCoverage: "complete" });
      expect(await tools.mcp("verify", { directory, id: claim.id })).toEqual(summary);

      const uncertain = { ...claim, id: "legacy", references: [...claim.references, legacy.ref] };
      expect(await tools.mcp("claim", uncertain)).toMatchObject({ distinctGroups: 2, copyWitnessCoverage: "unknown" });
      const rendered = await tools.cli("export", { directory, id: uncertain.id });
      expect(await tools.mcp("export", { directory, id: uncertain.id })).toEqual(rendered);
      const rows = Schema.decodeUnknownSync(Report)(rendered).report.split("\n");
      expect(rows.find((row) => row.includes(mirror.ref.derivativeId))).toContain("copy-witness=verified");
      expect(rows.find((row) => row.includes(legacy.ref.derivativeId))).toContain("copy-witness=unknown");
      expect(rows.join("\n")).toContain("Editorial independence remains unreviewed");

      const receipt = await readFile(mirror.path);
      const damage = object(JSON.parse(receipt.toString()));
      await writeFile(mirror.path, JSON.stringify({ ...damage, capturedAtMs: 0 }));
      const check = { directory, id: claim.id };
      const wrongTime = await tools.mcp("export", check, true);
      expect(wrongTime).toMatchObject({ code: "content-copy-indeterminate" });
      await writeFile(mirror.path, JSON.stringify({ ...damage, contentCopy: null }));
      const failure = await tools.mcp("verify", check, true);
      expect(failure).toEqual({ kind: "execution", code: "content-copy-indeterminate", message: expect.any(String) });
      expect(await tools.cli("verify", check, 1)).toEqual(failure);
      await unlink(mirror.path);
      expect(await tools.cli("export", check, 1)).toEqual(failure);
      expect(await tools.mcp("export", check, true)).toEqual(failure);
      await writeFile(mirror.path, receipt);
      expect(await tools.cli("verify", check)).toEqual(summary);
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("rechecks complete publication assertions and filters before the limit on both transports", { timeout: 35_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "research-publication-journey-"));
  const directory = join(root, "packet");
  const date = "2001-04-14";
  const question = "Which reports discussed Fenpack?";
  try {
    await journey(root, {}, async (tools) => {
      await tools.cli("init", { directory, question });
      await seedPassage(directory, "alpha", `Published: ${date}\nFenpack release recorded by alpha.\n`);
      await seedPassage(directory, "beta", `Published: ${date}\nFenpack release recorded by beta.\n`);
      await tools.mcp("reindex", { directory });
      const search = { directory, text: "Fenpack release" };
      const baseline = object(await tools.cli("query", search));
      expect(baseline["kind"]).toBe("complete");
      expect(baseline).not.toHaveProperty("publicationCoverage");
      const passages = Schema.decodeUnknownSync(Schema.Array(Passage))(baseline["passages"]);
      expect(passages).toHaveLength(2);
      const [undated, dated] = passages;
      if (!undated || !dated) throw new Error("Expected two ranked canonical passages");
      const endByte = Buffer.byteLength(`Published: ${date}`);
      const annotation = { directory, revisionId: dated.revisionId, publicationDate: date,
        evidence: { derivativeId: dated.derivativeId, startByte: 0, endByte } };
      const wrongRevision = { ...annotation, revisionId: undated.revisionId };
      const short = { ...annotation, evidence: { ...annotation.evidence, startByte: 1 } };
      expect(await tools.cli("record-publication-date", wrongRevision, 1)).toEqual(
        await tools.mcp("record-publication-date", short, true));
      expect(await readdir(join(directory, "sources"))).not.toContain("publication-dates");
      const record = await tools.cli("record-publication-date", annotation);
      expect(await tools.mcp("record-publication-date", annotation)).toEqual(record);
      expect(record).toMatchObject({ version: 2, kind: "source-asserted", semanticReview: "unreviewed",
        revisionId: dated.revisionId, publicationDate: date, evidence: annotation.evidence });

      const bounded = { ...search, publication: { from: date, through: date }, limit: 1 };
      const coverage = (undatedMatchingRevisionsExcluded: number) => ({
        publicationCoverage: { scope: "known-publication-dates", undatedMatchingRevisionsExcluded },
      });
      const bothQuery = async (input: Record<string, unknown>, expected: unknown) => {
        expect(await tools.cli("query", input)).toEqual(expected);
        expect(await tools.mcp("query", input)).toEqual(expected);
      };
      await bothQuery(bounded, { kind: "complete", passages: [dated], ...coverage(1) });
      await bothQuery({ ...bounded, sourceId: dated.sourceId }, { kind: "complete", passages: [dated], ...coverage(0) });
      await bothQuery({ ...bounded, sourceId: undated.sourceId }, { kind: "complete", passages: [], ...coverage(1) });
      await bothQuery({ ...bounded, sourceId: dated.sourceId, publication: { through: "2001-04-13" } },
        { kind: "complete", passages: [], ...coverage(0) });
      await bothQuery({ ...search, sourceId: undated.sourceId }, { kind: "complete", passages: [undated] });
      expect(await tools.cli("query", { ...bounded, publication: { from: date, through: "2001-04-13" } }, 2))
        .toEqual(await tools.mcp("query", { ...bounded, publication: { from: "2001-02-29" } }, true));
      await bothQuery(search, baseline);

      const claim = { directory, id: "release", text: "Fenpack was released in April.", eventDate: "2001-04-12",
        references: [citation(dated, "supports"), citation(undated, "opposes")] };
      await tools.mcp("claim", claim);
      const request = { directory, id: claim.id };
      const exported = Schema.decodeUnknownSync(Report)(await tools.cli("export", request));
      expect(await tools.mcp("export", request)).toEqual(exported);
      expect(exported.timeline).toContain("event=2001-04-12");
      expect(exported.timeline).toContain(`publication=${date} retrieval=unknown capture=unknown`);
      expect(exported.timeline).toContain("publication=unknown retrieval=unknown capture=unknown");
      const annotationPath = join(directory, "sources", "publication-dates", dated.revisionId + ".json");
      await writeFile(annotationPath, "damaged");
      expect(await tools.mcp("export", request, true)).toEqual(await tools.cli("export", request, 1));
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function canonicalSnapshot(directory: string) {
  const digestFile = async (path: string) => createHash("sha256").update(await readFile(path)).digest("hex");
  const files = new Map<string, string>();
  for (const name of [PACKET_LAYOUT.manifest, PACKET_LAYOUT.claims]) {
    files.set(name, await digestFile(join(directory, name)));
  }
  const sourceRoot = join(directory, PACKET_LAYOUT.sources);
  for (const entry of await readdir(sourceRoot, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      const path = join(entry.parentPath, entry.name);
      files.set(path.slice(directory.length + 1), await digestFile(path));
    }
  }
  return files;
}

it("reopens a legacy Onefile packet and resolves its original passages without extraction", { timeout: 30_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "research-legacy-onefile-"));
  const directory = join(root, "relocated-packet");
  const fixture = new URL("fixtures/legacy-onefile-packet/", import.meta.url);
  try {
    await cp(fileURLToPath(new URL("packet/", fixture)), directory, { recursive: true });
    const expected = Schema.decodeUnknownSync(Schema.Array(Passage))(
      JSON.parse(await readFile(new URL("passages.json", fixture), "utf8")),
    );
    expect(expected.length).toBeGreaterThan(0);
    const original = await canonicalSnapshot(directory);
    await journey(root, { PATH: "" }, async (tools) => {
      expect(await tools.mcp("status", { directory })).toEqual(await tools.cli("status", { directory }));
      expect(await tools.cli("reindex", { directory })).toMatchObject({ derivatives: 1 });
      const query = { directory, text: "relative resource references" };
      const result = { kind: "complete", passages: expected };
      expect(await tools.cli("query", query)).toEqual(result);
      expect(await tools.mcp("query", query)).toEqual(result);
      for (const { derivativeId, startByte, endByte, ...fields } of expected) {
        const locator = { directory, derivativeId, startByte, endByte };
        const passage = { derivativeId, startByte, endByte, ...fields };
        expect(await tools.cli("read", locator)).toEqual(passage);
        expect(await tools.mcp("read", locator)).toEqual(passage);
      }
    });
    expect(await canonicalSnapshot(directory)).toEqual(original);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("refreshes packet views over CLI and MCP, then preserves them if a later claim is corrupt", { timeout: 60_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "research-packet-views-"));
  const original = join(root, "packet");
  const moved = join(root, "moved");
  const firstId = "older";
  const secondId = "later";
  try {
    await journey(root, {}, async (tools) => {
      const packet = await tools.cli("init", { directory: original, question: "Do the sources agree?" });
      expect(await viewContents(original)).toEqual({
        report: INITIAL_PACKET_VIEWS[PACKET_LAYOUT.report], timeline: INITIAL_PACKET_VIEWS[PACKET_LAYOUT.timeline],
      });
      const supports = await seedPassage(original, "support", "The original source supports the statement.");
      const opposes = await seedPassage(original, "oppose", "A separate source opposes the statement.");
      const extra = await seedPassage(original, "later-source", "A later record supports another claim.");
      const readCitation = async (derivative: typeof supports, relation: "supports" | "opposes") => {
        const locator = { directory: original, derivativeId: derivative.derivativeId, startByte: 0, endByte: derivative.byteLength };
        return citation(Schema.decodeUnknownSync(Passage)(await tools.mcp("read", locator)), relation);
      };
      const supportCitation = await readCitation(supports, "supports");
      const first = {
        directory: original, id: firstId, text: "The initial claim is contested.", eventDate: "2024-02-29",
        references: [supportCitation, await readCitation(opposes, "opposes")],
      };
      expect(await tools.mcp("claim", first)).toMatchObject({ supportingGroups: 1, opposingGroups: 1 });
      const stale = { ...first, id: "stale", references: [{ ...supportCitation, sha256: "0".repeat(64) }] };
      const beforeStale = await canonicalSnapshot(original);
      const staleResult = await tools.cli("claim", stale, 1);
      expect(staleResult).toMatchObject({ code: "evidence-invalid" });
      expect(await tools.mcp("claim", stale, true)).toEqual(staleResult);
      expect(await canonicalSnapshot(original)).toEqual(beforeStale);
      const before = await viewContents(original);
      const returned = Schema.decodeUnknownSync(Report)(await tools.cli("export", { directory: original, id: firstId }));
      expect(await tools.mcp("export", { directory: original, id: firstId, writeViews: false })).toEqual(returned);
      expect(await tools.mcp("export", { directory: original, writeViews: false }, true))
        .toMatchObject({ kind: "usage", code: "invalid-input" });
      expect(await tools.cliFlags("export", ["--input-json", JSON.stringify({ directory: original }), "--write-views"], 2))
        .toMatchObject({ kind: "usage", code: "invalid-input" });
      expect(await viewContents(original)).toEqual(before);

      const firstPublished = Schema.decodeUnknownSync(Report)(
        await tools.cliFlags("export", ["--directory", original, "--write-views"]),
      );
      for (const key of ["report", "timeline"] as const) {
        expect(firstPublished[key].slice(0, returned[key].length)).toBe(returned[key]);
        expect(firstPublished[key].slice(returned[key].length)).toMatch(/^<!-- packet-view-sha256: [a-f0-9]{64} -->\n$/u);
      }
      expect(await viewContents(original)).toEqual(firstPublished);

      const second = {
        directory: original, id: secondId, text: "A later record provides another witness.", eventDate: "2025-09-01",
        references: [await readCitation(extra, "supports")],
      };
      expect(await tools.cli("claim", second)).toMatchObject({ supportingGroups: 1 });
      expect(await viewContents(original)).toEqual(firstPublished);
      const canonical = await canonicalSnapshot(original);

      const originalTimeline = join(original, PACKET_LAYOUT.timeline);
      const annotated = { ...firstPublished, timeline: firstPublished.timeline + "\nUser follow-up note.\n" };
      await writeFile(originalTimeline, annotated.timeline);
      const protectedView = await tools.observeCli("export", ["--directory", original, "--write-views"]);
      expect(protectedView).toMatchObject({ code: 1, outcome: { ok: false, error: { code: "view-protected" } } });
      expect(await viewContents(original)).toEqual(annotated);
      expect(await tools.mcp("export", { directory: original, writeViews: true }, true))
        .toEqual(protectedView.outcome["error"]);
      expect(await viewContents(original)).toEqual(annotated);
      expect(await canonicalSnapshot(original)).toEqual(canonical);
      const notes = join(original, "timeline-with-notes.md");
      await rename(originalTimeline, notes);

      const changedBody = firstPublished.timeline.replace("The initial claim is contested.", "An edited note.");
      expect(changedBody).not.toBe(firstPublished.timeline);
      await writeFile(originalTimeline, changedBody);
      expect(await tools.mcp("export", { directory: original, writeViews: true }, true))
        .toEqual(protectedView.outcome["error"]);
      expect(await viewContents(original)).toEqual({ report: firstPublished.report, timeline: changedBody });
      expect(await canonicalSnapshot(original)).toEqual(canonical);

      // A prior release wrote unmarked views that looked exactly like return-only output.
      await writeFile(originalTimeline, returned.timeline);
      expect(await tools.mcp("export", { directory: original, writeViews: true }, true))
        .toEqual(protectedView.outcome["error"]);
      expect(await viewContents(original)).toEqual({ report: firstPublished.report, timeline: returned.timeline });
      expect(await canonicalSnapshot(original)).toEqual(canonical);
      await rename(originalTimeline, join(original, "timeline-legacy.md"));

      const refreshed = Schema.decodeUnknownSync(Report)(await tools.mcp("export", {
        directory: original, id: firstId, writeViews: true,
      }));
      expect(refreshed.report).toContain(`claim="${firstId}"`);
      expect(refreshed.report).toContain(`claim="${secondId}"`);
      expect(refreshed.report).toContain("relation=supports");
      expect(refreshed.report).toContain("relation=opposes");
      expect(refreshed.timeline).toContain("event=2024-02-29");
      expect(refreshed.timeline).toContain("event=2025-09-01");
      expect(refreshed.timeline.indexOf("event=2024-02-29")).toBeLessThan(refreshed.timeline.indexOf("event=2025-09-01"));
      expect(await viewContents(original)).toEqual(refreshed);
      expect(await canonicalSnapshot(original)).toEqual(canonical);
      expect(await readFile(notes, "utf8")).toEqual(annotated.timeline);
      expect(await readFile(join(original, "timeline-legacy.md"), "utf8")).toEqual(returned.timeline);

      const indexed = await tools.cli("reindex", { directory: original });
      const query = { directory: original, text: "supports", limit: 2 };
      const beforeMove = object(await tools.cli("query", query));
      expect(beforeMove).toMatchObject({ kind: "complete", passages: expect.arrayContaining([
        expect.objectContaining({ derivativeId: supports.derivativeId }),
      ]) });
      expect(await tools.mcp("query", query)).toEqual(beforeMove);
      const verification = await tools.cli("verify", { directory: original, id: firstId });
      await rename(original, moved);
      await tools.restart();
      expect(await tools.mcp("status", { directory: moved })).toEqual(packet);
      await unlink(join(moved, "index.sqlite"));
      expect(await tools.mcp("query", { ...query, directory: moved })).toEqual({ kind: "index-missing" });
      expect(await tools.mcp("reindex", { directory: moved })).toEqual(indexed);
      expect(await tools.cli("query", { ...query, directory: moved })).toEqual(beforeMove);
      expect(await tools.mcp("query", { ...query, directory: moved })).toEqual(beforeMove);
      expect(await tools.mcp("verify", { directory: moved, id: firstId })).toEqual(verification);
      expect(await tools.cliFlags("export", ["--directory", moved, "--write-views"])).toEqual(refreshed);
      expect(await viewContents(moved)).toEqual(refreshed);
      expect(await canonicalSnapshot(moved)).toEqual(canonical);

      const timelinePath = join(moved, PACKET_LAYOUT.timeline);
      await writeFile(timelinePath, "User-authored notes.\n");
      expect(await tools.mcp("export", { directory: moved, writeViews: true }, true))
        .toMatchObject({ kind: "execution", code: "view-protected" });
      expect(await viewContents(moved)).toEqual({ report: refreshed.report, timeline: "User-authored notes.\n" });

      const outsidePath = join(root, "unrelated.md");
      await writeFile(outsidePath, "Outside the packet.\n");
      await unlink(timelinePath);
      await symlink(outsidePath, timelinePath);
      expect(await tools.cliFlags("export", ["--directory", moved, "--write-views"], 1))
        .toMatchObject({ kind: "execution", code: "view-protected" });
      expect(await readFile(outsidePath, "utf8")).toBe("Outside the packet.\n");
      expect(await readFile(join(moved, PACKET_LAYOUT.report), "utf8")).toBe(refreshed.report);
      await unlink(timelinePath);
      await writeFile(timelinePath, refreshed.timeline);

      // The original claim can still render. A full refresh must check the later claim too.
      await writeFile(join(moved, PACKET_LAYOUT.sources, "blobs", extra.sha256), "tampered");
      const locator = { directory: moved, derivativeId: extra.derivativeId, startByte: 0, endByte: extra.byteLength };
      const corruptRead = await tools.cli("read", locator, 1);
      expect(corruptRead).toMatchObject({ code: "evidence-invalid" });
      expect(await tools.mcp("read", locator, true)).toEqual(corruptRead);
      const corrupted = await canonicalSnapshot(moved);
      expect(await tools.mcp("export", { directory: moved, id: firstId })).toEqual(returned);
      const failure = await tools.mcp("export", { directory: moved, writeViews: true }, true);
      expect(failure).toMatchObject({ kind: "execution", code: "evidence-invalid" });
      expect(await tools.cliFlags("export", ["--directory", moved, "--write-views"], 1)).toEqual(failure);
      expect(await viewContents(moved)).toEqual(refreshed);
      expect(await canonicalSnapshot(moved)).toEqual(corrupted);
      const entries = await readdir(moved);
      expect(entries).not.toContain(".packet-views.lock");
      expect(entries.filter((name) => name.startsWith(".staged-view-"))).toEqual([]);
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

function waitForFile(path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const watcher = watch(dirname(path), check);
    const timeout = setTimeout(() => finish(new Error("The export did not reach the rename barrier.")), 10_000);
    function finish(error?: Error) {
      clearTimeout(timeout);
      watcher.close();
      if (error) reject(error);
      else resolve();
    }
    function check() {
      if (existsSync(path)) finish();
    }
    watcher.once("error", finish);
    check();
  });
}

it("serializes overlapping stdio MCP and CLI refreshes around a canonical claim change", { timeout: 60_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "research-view-writers-"));
  const directory = join(root, "packet");
  const ready = join(root, "first-at-timeline");
  const release = join(root, "release-first");
  const preload = join(root, "pause-timeline.mjs");
  const guard = join(directory, ".packet-views.lock");
  const request = { directory, writeViews: true };
  const flags = ["--directory", directory, "--write-views"];
  const secondId = "second-generation";
  try {
    // Pause only the real MCP process, and only inside its first timeline rename.
    await writeFile(preload, `
      import { existsSync, watch } from "node:fs";
      import fs from "node:fs/promises";
      import { syncBuiltinESMExports } from "node:module";
      const rename = fs.rename;
      let paused = false;
      fs.rename = async (source, destination) => {
        if (!paused && destination === ${JSON.stringify(join(directory, PACKET_LAYOUT.timeline))}) {
          paused = true;
          await fs.writeFile(${JSON.stringify(ready)}, "");
          await new Promise((resolve, reject) => {
            const watcher = watch(${JSON.stringify(root)}, check);
            const timer = setTimeout(() => finish(new Error("The test did not release the rename barrier.")), 15000);
            function finish(error) {
              clearTimeout(timer);
              watcher.close();
              if (error) reject(error); else resolve();
            }
            function check() {
              if (existsSync(${JSON.stringify(release)})) finish();
            }
            watcher.once("error", finish);
            check();
          });
        }
        return rename(source, destination);
      };
      syncBuiltinESMExports();
    `);
    await journey(root, {}, async (tools) => {
      await tools.cli("init", { directory, question: "What did the witnesses see?" });
      const source = await seedPassage(directory, "views-race", "The witness reported a visible signal.");
      const locator = { directory, derivativeId: source.derivativeId, startByte: 0, endByte: source.byteLength };
      const reference = citation(Schema.decodeUnknownSync(Passage)(await tools.mcp("read", locator)), "supports");
      const claim = { directory, id: "first-generation", text: "The first claim.", eventDate: null, references: [reference] };
      await tools.cli("claim", claim);

      const firstRefresh = tools.mcp("export", request).then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      let contender;
      try {
        await waitForFile(ready);
        await tools.cli("claim", { ...claim, id: secondId, text: "The later claim." });
        contender = await tools.observeCli("export", flags);
      } finally {
        await writeFile(release, "");
        await firstRefresh;
      }

      const first = await firstRefresh;
      if (!first.ok) throw first.error;
      const afterFirst = await viewContents(directory);
      if (contender.code === 0) {
        const marker = `claim="${secondId}"`;
        throw new Error(`Both writers returned success. Second claim in final report: ${afterFirst.report.includes(marker)}; in final timeline: ${afterFirst.timeline.includes(marker)}.`);
      }
      expect(contender).toMatchObject({ code: 1, outcome: { ok: false, error: { code: "views-busy" } } });
      expect(afterFirst).toEqual(first.value);
      expect(afterFirst.report).not.toContain(secondId);
      expect(await readdir(directory)).not.toContain(".packet-views.lock");

      const second = Schema.decodeUnknownSync(Report)(await tools.cliFlags("export", flags));
      expect(second.report).toContain(`claim="${secondId}"`);
      expect(second.timeline).toContain(`claim="${secondId}"`);
      expect(await viewContents(directory)).toEqual(second);
      expect(await readdir(directory)).not.toContain(".packet-views.lock");

      // A guard left by a dead writer is indistinguishable from a live one.
      await writeFile(guard, "", { flag: "wx" });
      const stale = await tools.mcp("export", request, true);
      expect(stale).toMatchObject({
        code: "views-busy",
        message: expect.stringContaining("only after confirming no writer is active"),
      });
      expect(await tools.cliFlags("export", flags, 1)).toEqual(stale);
      expect(await readFile(guard, "utf8")).toBe("");
      expect(await viewContents(directory)).toEqual(second);
      expect(await tools.mcp("export", { directory, id: secondId })).toMatchObject({
        report: expect.stringContaining(`claim="${secondId}"`),
      });
      // The test created this abandoned guard and knows no writer holds it.
      await unlink(guard);
      expect(await tools.mcp("export", request)).toEqual(second);
      expect(await readdir(directory)).not.toContain(".packet-views.lock");
    }, preload);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
