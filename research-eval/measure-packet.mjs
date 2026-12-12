import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { archiveSourceDerivative, archiveSourceRevision } from "../research-core/src/store/source-revisions.ts";
import { digest, loadFenpack, readRange, stageArchive } from "./fenpack.mjs";

const cliEntry = fileURLToPath(new URL("../cli/src/cli.ts", import.meta.url));
const mcpEntry = fileURLToPath(new URL("../research-mcp/src/stdio.ts", import.meta.url));
const work = fileURLToPath(new URL("../.work/tmp/", import.meta.url));
const deadline = { timeout: 10_000 };
const fixture = await loadFenpack();
await mkdir(work, { recursive: true });
const root = await mkdtemp(join(work, "research-packet-measure-"));
const env = { HOME: root, TMPDIR: root };
const directory = join(root, "packet");

function cli(name, fields) {
  const args = fields === undefined ? [] : ["--input-json", JSON.stringify({ directory, ...fields })];
  const child = spawnSync(process.execPath, [cliEntry, "research", name, ...args], {
    cwd: root, env, encoding: "utf8", ...deadline,
  });
  if (child.error) throw child.error;
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stderr, "");
  assert.match(child.stdout, /^[^\n]+\n$/u);
  const value = JSON.parse(child.stdout);
  if (fields === undefined) return value;
  assert.equal(value.ok, true);
  return value.result;
}

async function withMcp(use) {
  const client = new Client({ name: "research-packet-measure", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath, args: [mcpEntry], cwd: root, env, stderr: "pipe",
  });
  const errors = [];
  client.onerror = (error) => errors.push(error.message);
  transport.stderr.on("data", (chunk) => errors.push(chunk.toString()));
  try {
    await client.connect(transport, deadline);
    return await use({
      list: () => client.listTools(undefined, deadline),
      async call(name, fields) {
        const reply = await client.callTool({ name, arguments: { directory, ...fields } }, undefined, deadline);
        const value = reply.structuredContent;
        assert.equal(reply.isError, false);
        assert.deepEqual(reply.content, [{ type: "text", text: JSON.stringify(value) }]);
        assert.equal(value?.ok, true);
        return value.result;
      },
    });
  } finally {
    await client.close();
    assert.deepEqual(errors, []);
  }
}

async function timed(action) {
  const start = performance.now();
  const value = await action();
  return { ms: performance.now() - start, value };
}

function summarize(times) {
  const sorted = [...times].sort((a, b) => a - b);
  const percentile = (p) => Number(sorted[Math.ceil(sorted.length * p) - 1].toFixed(3));
  return { n: times.length, minMs: percentile(0.01), p50Ms: percentile(0.5), p95Ms: percentile(0.95), maxMs: percentile(1) };
}

async function setup() {
  const firstCli = await timed(() => cli("schema"));
  const freshMcp = () => {
    const start = performance.now();
    return withMcp(async ({ list }) => ({ value: await list(), ms: performance.now() - start }));
  };
  const firstMcp = await freshMcp();
  assert.deepEqual(firstMcp.value, firstCli.value);
  const repeatCli = [];
  const repeatMcp = [];
  for (let i = 0; i < 9; i++) {
    const cliSample = await timed(() => cli("schema"));
    const mcpSample = await freshMcp();
    assert.deepEqual(cliSample.value, firstCli.value);
    assert.deepEqual(mcpSample.value, firstCli.value);
    repeatCli.push(cliSample.ms);
    repeatMcp.push(mcpSample.ms);
  }
  const connected = await withMcp(async ({ list }) => {
    const samples = [];
    for (let i = 0; i < 9; i++) {
      const { ms, value } = await timed(list);
      assert.deepEqual(value, firstCli.value);
      samples.push(ms);
    }
    return summarize(samples);
  });
  return { cliFirstMs: firstCli.ms, mcpFirstMs: firstMcp.ms,
    cliRepeatFresh: summarize(repeatCli), mcpRepeatFresh: summarize(repeatMcp), mcpConnectedList: connected };
}

async function seed() {
  const packet = cli("init", { question: "What does Fenpack say about the checksum?" });
  for (const source of fixture.sources.values()) {
    const { raw } = await stageArchive(source, root);
    const bytes = await readFile(source.path);
    const revision = await archiveSourceRevision(directory, { sourceUrl: source.url, bytes: raw });
    assert.equal(revision.sha256, digest(raw));
    assert.deepEqual(await readFile(join(directory, "sources", "blobs", revision.sha256)), raw);
    await archiveSourceDerivative(directory, {
      revisionId: revision.revisionId, rawSha256: revision.sha256, bytes,
      expectedSha256: source.sha256, extractor: { name: "fenpack-fixture", version: "1" },
    });
  }
  return packet;
}

try {
  const startup = await setup();
  const packet = await seed();
  const result = await withMcp(async ({ call }) => {
    assert.deepEqual(await call("status", {}), packet);
    const index = cli("reindex", {});
    assert.deepEqual(await call("reindex", {}), index);
    assert.equal(index.derivatives, fixture.sources.size);
    const input = { text: "checksum", limit: 1 };
    const expected = cli("query", input);
    assert.equal(expected.kind, "complete");
    assert.equal(expected.passages.length, 1);
    const [hit] = expected.passages;
    assert.match(hit.passage, /checksum/iu);
    assert.deepEqual(cli("read", readRange(hit)), hit);
    assert.deepEqual(await call("read", readRange(hit)), hit);

    const query = { cli: [], mcp: [] };
    const routes = { cli, mcp: call };
    for (let i = 0; i < 21; i++) {
      for (const route of i % 2 === 0 ? ["cli", "mcp"] : ["mcp", "cli"]) {
        const { ms, value } = await timed(() => routes[route]("query", input));
        assert.deepEqual(value, expected);
        query[route].push(ms);
      }
    }

    let packetBytes = 0;
    for (const path of await readdir(directory, { recursive: true })) {
      const item = await stat(join(directory, path));
      if (item.isFile()) packetBytes += item.size;
    }
    return { index, packetBytes, indexBytes: (await stat(join(directory, "index.sqlite"))).size,
      query: { cli: summarize(query.cli), mcp: summarize(query.mcp),
        resultJsonBytes: Buffer.byteLength(JSON.stringify(expected)) } };
  });
  console.log(JSON.stringify({ node: process.version, sqlite: process.versions.sqlite, startup, ...result }));
} finally {
  await rm(root, { recursive: true, force: true });
}
