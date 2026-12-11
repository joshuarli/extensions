import assert from "node:assert/strict";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { cite, digest, readRange, stageArchive } from "./fenpack.mjs";

const ownedSha256 = "720fbe11974ff2036a8de9f4f1c9d0adfd257a828b1093d45dbf699ea053bdd4";
const term = "relative resource references";

async function timed(action) {
  const start = performance.now();
  const value = await action();
  return { ms: performance.now() - start, value };
}

function summarize(times) {
  const sorted = [...times].sort((a, b) => a - b);
  const percentile = (p) => Number(sorted[Math.ceil(sorted.length * p) - 1].toFixed(3));
  return { n: times.length, p50Ms: percentile(0.5), p95Ms: percentile(0.95) };
}

async function sample(n, action, expected) {
  const times = [];
  for (let i = 0; i < n; i++) {
    const { ms, value } = await timed(action);
    assert.deepEqual(value, expected);
    times.push(ms);
  }
  return summarize(times);
}

async function fileBytes(directory) {
  let bytes = 0;
  for (const path of await readdir(directory, { recursive: true })) {
    const item = await stat(join(directory, path));
    if (item.isFile()) bytes += item.size;
  }
  return bytes;
}

// A read-only SQL control. Production also checks FTS integrity, canonical
// coverage and blobs on every query. This statement deliberately omits those.
function ftsOnly(index, input, expected, n) {
  const database = new DatabaseSync(index, { readOnly: true, allowExtension: false });
  try {
    const query = database.prepare(`
      SELECT passageId FROM passages WHERE passages MATCH ? AND derivativeId = ?
      ORDER BY bm25(passages), passageId LIMIT 1
    `);
    const match = () => query.get(`"${input.text}"`, input.derivativeId)?.passageId;
    assert.equal(match(), expected);
    const times = [];
    for (let i = 0; i < n; i++) {
      const start = performance.now();
      const id = match();
      times.push(performance.now() - start);
      assert.equal(id, expected);
    }
    return summarize(times);
  } finally {
    database.close();
  }
}

async function benchmark(routes, name, input, n) {
  const expected = await routes.both(name, input);
  return {
    cli: await sample(n, () => routes.cli(name, input), expected),
    mcp: await sample(n, () => routes.mcp(name, input), expected),
    resultJsonBytes: Buffer.byteLength(JSON.stringify(expected)),
    value: expected,
  };
}

async function ingest(routes, route, input, raw, directory) {
  const before = await fileBytes(directory);
  const { ms, value } = await timed(() => routes[route]("ingest-onefile", input));
  assert.equal(value.revision.sha256, digest(raw));
  assert.deepEqual(await readFile(routes.blob(value.revision.sha256)), raw);
  const derived = await readFile(routes.blob(value.derivative.sha256));
  assert.equal(digest(derived), value.derivative.sha256);
  return {
    value,
    metric: {
      route, ms: Number(ms.toFixed(3)), rawBytes: raw.length, derivativeBytes: derived.length,
      packetAddedBytes: await fileBytes(directory) - before,
    },
  };
}

export async function measureOffline({ root, primary, fixture, cliRecord, cliCall, withMcp, withPacket }) {
  const file = process.env.R8_ONEFILE_FIXTURE;
  assert.ok(file && isAbsolute(file), "Set R8_ONEFILE_FIXTURE to the absolute path of the qualified Defuddle fixture");
  const raw = await readFile(file);
  assert.equal(digest(raw), ownedSha256, "Owned Onefile fixture hash");
  const trace = process.env.R8_TRACE === "1";
  const count = trace ? 2 : 9;
  const ftsCount = trace ? 2 : 101;

  const cliSchema = () => cliRecord(root, ["schema"], 0, {});
  const cliFirst = await timed(cliSchema);
  const freshMcp = async () => {
    const start = performance.now();
    return await withMcp(root, async ({ list }) => {
      const value = await list();
      return { value, ms: performance.now() - start };
    }, {});
  };
  const mcpFirst = await freshMcp();
  assert.deepEqual(mcpFirst.value, cliFirst.value);
  const connect = [];
  for (let i = 0; i < (trace ? 1 : 3); i++) {
    const next = await freshMcp();
    assert.deepEqual(next.value, cliFirst.value);
    connect.push(next.ms);
  }
  const startup = {
    cliFirst: summarize([cliFirst.ms]),
    cliRepeatFreshProcesses: await sample(count, cliSchema, cliFirst.value),
    mcpFirstConnectAndList: summarize([mcpFirst.ms]),
    mcpRepeatConnectAndList: summarize(connect),
    mcpConnectedList: await withMcp(root, async ({ list }) => {
      assert.deepEqual(await list(), cliFirst.value);
      return await sample(count, list, cliFirst.value);
    }, {}),
  };

  const packet = { directory: "packet" };
  const init = cliCall(root, "init", { ...packet, question: "What does the owned local fixture say about relative resource references?" }, 0, {});
  assert.equal(init.ok, true);
  const saved = join(root, "owned.u.zip.html");
  await writeFile(saved, raw, { flag: "wx" });
  const original = await withPacket(root, packet, primary, async (routes) => {
    const directory = join(root, packet.directory);
    const captured = await ingest(routes, "cli", { archive: saved }, raw, directory);
    const input = { text: term, derivativeId: captured.value.derivative.derivativeId, limit: 1 };
    assert.deepEqual(await routes.both("query", input), { kind: "index-missing" });
    const index = await routes.both("reindex", {});
    assert.equal(index.derivatives, 1);
    const { value, ...query } = await benchmark(routes, "query", input, count);
    assert.equal(value.kind, "complete");
    assert.equal(value.passages.length, 1);
    const [hit] = value.passages;
    assert.ok(hit.passage.toLowerCase().includes(term));
    const id = "fixture-relative-resources";
    const receipt = await routes.both("claim", {
      id, text: "The archive notes discuss relative resource references.", eventDate: null,
      references: [cite(hit, "supports")],
    });
    assert.equal(receipt.mechanicalIntegrity, "verified");
    return { id, input, hit, captured, query, index,
      ftsOnly: ftsOnly(join(directory, "index.sqlite"), input, hit.passageId, ftsCount) };
  });

  await rm(saved);
  const destination = join(root, "relocated");
  await mkdir(destination);
  await rename(join(root, packet.directory), join(destination, packet.directory));
  const expansion = await stageArchive(fixture.sources.get("expansion"), destination);
  const resumed = await withPacket(destination, packet, primary, async (routes) => {
    const directory = join(destination, packet.directory);
    assert.deepEqual(await routes.both("status", {}), init.result);
    assert.deepEqual(await routes.both("read", readRange(original.hit)), original.hit);
    const captured = await ingest(routes, "mcp", { archive: expansion.archive }, expansion.raw, directory);
    assert.notEqual(captured.value.revision.revisionId, original.captured.value.revision.revisionId);
    const oldIndex = await routes.both("query", original.input);
    assert.deepEqual(oldIndex, { kind: "index-stale" });
    const index = await routes.both("reindex", {});
    assert.equal(index.derivatives, 2);
    assert.deepEqual(await routes.both("query", { text: "unmatched phoneme", limit: 1 }), {
      kind: "complete", passages: [],
    });
    const { value: queryValue, ...query } = await benchmark(routes, "query", original.input, count);
    assert.deepEqual(queryValue, { kind: "complete", passages: [original.hit] });
    const { value: verified, ...verify } = await benchmark(routes, "verify", { id: original.id }, count);
    assert.equal(verified.supportingGroups, 1);
    const { value: exported, ...report } = await benchmark(routes, "export", { id: original.id }, count);
    assert.match(exported.report, /relation=supports/u);
    const indexFile = join(directory, "index.sqlite");
    return { query, verify, report, captured, index,
      ftsOnly: ftsOnly(indexFile, original.input, original.hit.passageId, ftsCount),
      packetBytes: await fileBytes(directory), indexBytes: (await stat(indexFile)).size };
  });

  return {
    workload: "owned Onefile, then local Fenpack expansion",
    mode: trace ? "syscall trace; do not compare timings" : "wall time",
    node: process.version, sqlite: process.versions.sqlite,
    fixtureSha256: ownedSha256, startup,
    initial: { query: original.query, ftsOnly: original.ftsOnly, index: original.index, ingest: original.captured.metric },
    resumed: { query: resumed.query, ftsOnly: resumed.ftsOnly, verify: resumed.verify, report: resumed.report,
      index: resumed.index, ingest: resumed.captured.metric, packetBytes: resumed.packetBytes, indexBytes: resumed.indexBytes },
    blobDigests: [original.captured.value, resumed.captured.value].map(
      ({ revision, derivative }) => ({ raw: revision.sha256, derivative: derivative.sha256 })),
    acquisitions: [
      { phase: "initial", revisionId: original.captured.value.revision.revisionId },
      { phase: "resume", revisionId: resumed.captured.value.revision.revisionId },
    ],
  };
}
