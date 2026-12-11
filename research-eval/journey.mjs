import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cliEntry = fileURLToPath(new URL("../cli/src/cli.ts", import.meta.url));
const mcpEntry = fileURLToPath(new URL("../research-mcp/src/stdio.ts", import.meta.url));
const work = fileURLToPath(new URL("../.work/", import.meta.url));
const fixtures = new URL("fixtures/", import.meta.url);
const deadline = { timeout: 10_000 };

async function fixturePlan() {
  const corpus = JSON.parse(await readFile(new URL("corpus.json", fixtures), "utf8"));
  const expected = JSON.parse(await readFile(new URL("expected.json", fixtures), "utf8"));
  const sources = new Map();
  for (const source of corpus.sources) {
    const bytes = await readFile(new URL(source.file, fixtures));
    assert.equal(bytes.length, source.bytes, source.id);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), source.sha256, source.id);
    assert.ok(!sources.has(source.id), source.id);
    sources.set(source.id, bytes);
  }
  for (const edge of expected.evidence) {
    const bytes = sources.get(edge.source);
    const [start, end] = edge.byte_range;
    assert.ok(bytes && start >= 0 && end > start && end <= bytes.length, edge.source);
    assert.equal(bytes.subarray(start, end).toString("utf8"), edge.quote);
  }
  const [initial, resume] = corpus.phases;
  return {
    initialSources: initial.discover,
    newSourcesOnResume: resume.discover,
    retainWithoutReacquisition: resume.retain_unchanged,
    claimIds: expected.claims.map(({ id }) => id),
    evidenceEdges: expected.evidence.length,
    sameOrigin: expected.independence.same_origin,
    unknownPublicationDates: expected.unknown_publication_dates,
  };
}

function cliRecord(cwd, args, exit = 0) {
  const child = spawnSync(process.execPath, [cliEntry, "research", ...args], {
    cwd, env: { HOME: cwd }, encoding: "utf8", ...deadline,
  });
  if (child.error) throw child.error;
  assert.equal(child.signal, null, args[0]);
  assert.equal(child.status, exit, child.stderr);
  if (exit === 0) assert.equal(child.stderr, "");
  assert.match(child.stdout, /^[^\n]+\n$/u, "CLI must write exactly one newline-terminated JSON record");
  return JSON.parse(child.stdout);
}

async function withMcp(cwd, use) {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const client = new Client({ name: "fenpack-offline-acceptance", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath, args: [mcpEntry], cwd, env: { HOME: cwd }, stderr: "pipe",
  });
  const protocolErrors = [];
  let stderr = "";
  transport.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
  client.onerror = (error) => { protocolErrors.push(error.message); };
  try {
    await client.connect(transport, deadline);
    const call = async (name, input) => {
      const reply = await client.callTool({ name, arguments: input }, undefined, deadline);
      const outcome = reply.structuredContent;
      assert.equal(typeof outcome?.ok, "boolean", name);
      assert.equal(reply.isError, !outcome.ok, name);
      assert.deepEqual(reply.content, [{ type: "text", text: JSON.stringify(outcome) }], name);
      return outcome;
    };
    return await use({ list: () => client.listTools(undefined, deadline), call });
  } finally {
    await client.close();
    assert.equal(stderr, "", "stdio MCP emitted stderr");
    assert.deepEqual(protocolErrors, [], "stdio MCP protocol errors");
  }
}

function cliCall(cwd, name, input, exit) {
  return cliRecord(cwd, [name, "--input-json", JSON.stringify(input)], exit);
}

async function publicPacketChecks(root, report) {
  const discovery = cliRecord(root, ["schema"]);
  assert.ok(Array.isArray(discovery.tools), "CLI schema must contain tools");
  await withMcp(root, async ({ list }) => {
    assert.deepEqual(await list(), discovery, "CLI and MCP tool declarations differ");
  });
  report.advertisedOperations = discovery.tools.map(({ name }) => name);
  report.verified.push("CLI and stdio MCP advertise identical tool declarations");
  const missing = ["init", "status"].filter((name) => !report.advertisedOperations.includes(name));
  assert.deepEqual(missing, [], "Required R2 public operations are missing");

  const question = "What do the synthetic Fenpack sources say about release timing and block checksums?";
  const packet = { directory: "packet" };
  const mcpPacket = { directory: "mcp-packet" };
  const initial = cliCall(root, "init", { ...packet, question });
  assert.equal(initial.ok, true);
  assert.equal(initial.result.question, question);
  assert.ok(initial.result.packetId);
  await withMcp(root, async ({ call }) => {
    assert.deepEqual(await call("status", packet), initial);
    assert.deepEqual(cliCall(root, "status", packet), initial);
    const peer = await call("init", { ...mcpPacket, question });
    assert.equal(peer.ok, true);
    assert.equal(peer.result.question, question);
    assert.ok(peer.result.packetId);
    assert.notEqual(peer.result.packetId, initial.result.packetId);
    assert.deepEqual(cliCall(root, "status", mcpPacket), peer);
  });
  report.verified.push("successfully create with each transport and reopen with its peer");

  const manifest = await readFile(join(root, "packet", "manifest.json"));
  assert.deepEqual(JSON.parse(manifest), initial.result);
  const destination = join(root, "relocated");
  await mkdir(destination);
  await rename(join(root, "packet"), join(destination, "packet"));
  await withMcp(destination, async ({ call }) => {
    assert.deepEqual(await call("status", packet), initial);
    assert.deepEqual(cliCall(destination, "status", packet), initial);
    const oldPath = { directory: join(root, "packet") };
    const missingPacket = cliCall(destination, "status", oldPath, 1);
    assert.equal(missingPacket.ok, false);
    assert.equal(missingPacket.error.code, "packet-not-found");
    assert.deepEqual(await call("status", oldPath), missingPacket);
  });
  assert.deepEqual(await readFile(join(destination, "packet", "manifest.json")), manifest);
  report.verified.push("fresh processes reopen the moved packet with identical manifest bytes and reject its old path");
}

const report = {
  status: "not-qualified",
  fixture: "synthetic-fenpack",
  advertisedOperations: [],
  verified: [],
  pending: [
    "R6 offline fixture import, evidence query/read, claim, verification, and export contracts",
    "support/opposition and exact passage provenance, independent origin grouping, and unknown dates",
    "resume with retained locators and no acquisition of unchanged sources",
    "rebuild and stale-index controls, evidence failure controls, and equivalent route results",
  ],
};
let root;
try {
  report.expectedFixture = await fixturePlan();
  await mkdir(work, { recursive: true });
  root = await mkdtemp(join(work, "fenpack-"));
  await publicPacketChecks(root, report);
} catch (error) {
  report.failure = error instanceof Error ? error.message : String(error);
} finally {
  if (root) await rm(root, { recursive: true, force: true });
}
console.log(JSON.stringify(report));
process.exitCode = report.failure ? 1 : 2;
