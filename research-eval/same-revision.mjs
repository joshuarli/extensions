import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, rename, unlink } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { cite, digest, plain, readRange, stageArchive } from "./fenpack.mjs";

const tools = ["RESEARCH_DEFUDDLE", "RESEARCH_PANDOC"];
const alternateVars = ["R7_ALTERNATE_DEFUDDLE", "R7_ALTERNATE_PANDOC", "R7_ALTERNATE_DEFUDDLE_SHA256", "R7_ALTERNATE_PANDOC_SHA256"];
const section = "\n## Extracted text\n\n";

async function identify(env, provenance, fingerprints) {
  const executableSha256 = [];
  for (const key of tools) {
    const path = env[key];
    assert.ok(path && isAbsolute(path), `Specify an absolute executable path for ${key}`);
    if (!fingerprints.has(path)) {
      const hash = createHash("sha256");
      for await (const bytes of createReadStream(path)) hash.update(bytes);
      fingerprints.set(path, hash.digest("hex"));
    }
    const actual = fingerprints.get(path);
    assert.match(env[key + "_SHA256"] ?? "", /^[a-f0-9]{64}$/u, `Set the approved ${key}_SHA256`);
    assert.equal(actual, env[key + "_SHA256"], `Executable does not match the approved ${key}_SHA256`);
    executableSha256.push(actual);
  }
  return { provenance, executableSha256, version: digest(executableSha256.join("")) };
}

async function producers(primary, report) {
  const fingerprints = new Map();
  const primaryId = await identify(primary, "configured primary pair", fingerprints);
  const result = [{ env: primary, identity: primaryId }];
  const values = alternateVars.map((name) => process.env[name]);
  const provenance = process.env.R7_ALTERNATE_PROVENANCE?.trim();
  if (!provenance || values.some((value) => !value)) {
    report.blockers.push(
      "A second identifiable extraction pair is required for the locator check. Set alternate executable paths, approved SHA-256 digests, and R7_ALTERNATE_PROVENANCE.",
    );
    return result;
  }
  const env = Object.fromEntries([...tools, ...tools.map((key) => key + "_SHA256")].map((key, i) => [key, values[i]]));
  const identity = await identify(env, provenance, fingerprints);
  if (identity.version === primaryId.version) {
    report.blockers.push("The configured executable images are identical. A path alias or copied build cannot qualify as a second producer.");
    return result;
  }
  return [...result, { env, identity }];
}

function extractedBody(markdown) {
  const parts = markdown.toString("utf8").split(section);
  assert.equal(parts.length, 2, "Expected one extracted-text block in the text-only fixture");
  assert.ok(!parts[1].includes("\n## Selected media"));
  assert.ok(parts[1].trim());
  assert.notEqual(parts[1].trim(), "Extracted text is unavailable.");
  return parts[1];
}

export async function sameRevision({ root, fixture, report, primary, cliCall, withPacket }) {
  const pairs = await producers(primary, report);
  const author = fixture.sources.get("author");
  const edge = fixture.expected.evidence.find(({ claim, source }) => claim === "release-date" && source === author.id);
  const definition = fixture.expected.claims.find(({ id }) => id === edge.claim);
  const { archive, raw } = await stageArchive(author, root);
  const rawSha256 = digest(raw);
  const packet = { directory: "packet" };
  const initialized = cliCall(root, "init", { ...packet, question: definition.text }, 0, {});
  assert.equal(initialized.ok, true);
  const receipts = [];
  const bodies = [];
  const observations = [];
  for (const { env, identity } of pairs) {
    const outcome = cliCall(root, "ingest-onefile", { ...packet, archive, requestedUrl: author.url }, 0, env);
    assert.equal(outcome.ok, true, JSON.stringify(outcome));
    const { revision, derivative } = outcome.result;
    assert.equal(revision.sourceUrl, author.url);
    assert.equal(revision.sha256, rawSha256);
    assert.equal(derivative.revisionId, revision.revisionId);
    assert.equal(derivative.rawSha256, rawSha256);
    assert.deepEqual(derivative.extractor, { name: "defuddle-pandoc", version: identity.version });
    if (receipts.length) assert.deepEqual(revision, receipts[0].revision);
    const blobs = join(root, packet.directory, "sources", "blobs");
    assert.deepEqual(await readFile(join(blobs, rawSha256)), raw);
    const markdown = await readFile(join(blobs, derivative.sha256));
    assert.equal(digest(markdown), derivative.sha256);
    const body = extractedBody(markdown);
    assert.ok(plain(body).includes(edge.quote), "Extractor lost the planted evidence");
    receipts.push({ revision, derivative });
    bodies.push(body);
    observations.push({ ...identity, derivativeId: derivative.derivativeId, artifactSha256: derivative.sha256,
      extractedTextSha256: digest(body) });
  }
  assert.equal(new Set(receipts.map(({ derivative }) => derivative.derivativeId)).size, receipts.length);
  const second = bodies[1];
  const distinctText = typeof second === "string" &&
    bodies[0].trim().replace(/\s+/gu, " ") !== second.trim().replace(/\s+/gu, " ");
  // Prose diversity is diagnostic. The required check is distinct verified
  // derivative identities for the same raw revision and exact locator replay.
  report.production = { rawSha256, revisionId: receipts[0].revision.revisionId, observations, distinctText };

  await unlink(archive);
  const id = "same-revision-release";
  const { hits, verified } = await withPacket(root, packet, {}, async (routes) => {
    const index = await routes.both("reindex", {});
    assert.equal(index.derivatives, receipts.length);
    const hits = [];
    for (const { revision, derivative } of receipts) {
      const match = await routes.both("query", { text: "first Fenpack release", derivativeId: derivative.derivativeId });
      assert.equal(match.kind, "complete");
      const matching = match.passages.filter(({ passage }) => plain(passage) === edge.quote);
      assert.equal(matching.length, 1);
      const [hit] = matching;
      assert.equal(hit.derivativeId, derivative.derivativeId);
      assert.equal(hit.revisionId, revision.revisionId);
      assert.equal(hit.sourceId, revision.sourceId);
      assert.equal(hit.rawSha256, rawSha256);
      assert.equal(hit.sha256, derivative.sha256);
      const bytes = await readFile(routes.blob(hit.sha256));
      assert.equal(bytes.subarray(hit.startByte, hit.endByte).toString("utf8"), hit.passage);
      assert.deepEqual(await routes.both("read", readRange(hit)), hit);
      hits.push(hit);
    }
    const verified = await routes.both("claim", {
      id, text: definition.text, eventDate: null, references: hits.map((hit) => cite(hit, "supports")),
    });
    assert.deepEqual(verified, { id, mechanicalIntegrity: "verified", semanticReview: "unreviewed",
      copyWitnessCoverage: "complete", distinctGroups: 1, supportingGroups: 1, opposingGroups: 0 });
    return { hits, verified };
  });

  const moved = join(root, "relocated");
  await mkdir(moved);
  await rename(join(root, packet.directory), join(moved, packet.directory));
  await withPacket(moved, packet, {}, async (routes) => {
    assert.deepEqual(await routes.both("status", {}), initialized.result);
    for (const hit of hits) assert.deepEqual(await routes.both("read", readRange(hit)), hit);
    assert.deepEqual(await routes.both("verify", { id }), verified);
    assert.deepEqual(await readFile(routes.blob(rawSha256)), raw);
  });
  report.reopened = { locatorCount: hits.length, supportingGroups: verified.supportingGroups };
  report.verified.push("Fresh CLI and stdio MCP processes reopened the moved packet and resolved the original citation ranges with extractor configuration removed.");
  if (hits.length === 2) report.verified.push("The two derivative records resolve against the same preserved revision and count as one supporting group.");
}
