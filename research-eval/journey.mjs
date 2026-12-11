import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { digest, fenpackJourney, loadFenpack } from "./fenpack.mjs";
import { measureOffline } from "./measure.mjs";
import { sameRevision } from "./same-revision.mjs";

const cliEntry = fileURLToPath(new URL("../cli/src/cli.ts", import.meta.url));
const mcpEntry = fileURLToPath(new URL("../research-mcp/src/stdio.ts", import.meta.url));
const work = fileURLToPath(new URL("../.work/", import.meta.url));
const deadline = { timeout: 10_000 };
const tools = Object.fromEntries(["RESEARCH_DEFUDDLE", "RESEARCH_PANDOC", "RESEARCH_DEFUDDLE_SHA256", "RESEARCH_PANDOC_SHA256"]
  .filter((name) => process.env[name] !== undefined).map((name) => [name, process.env[name]]));
const localEnv = (cwd, producers) => ({ HOME: cwd, TMPDIR: cwd, ...producers });

function cliRecord(cwd, args, exit = 0, producers = tools) {
  const child = spawnSync(process.execPath, [cliEntry, "research", ...args], {
    cwd, env: localEnv(cwd, producers), encoding: "utf8", ...deadline,
  });
  if (child.error) throw child.error;
  assert.equal(child.signal, null, args[0]);
  const allowed = Array.isArray(exit) ? exit : [exit];
  assert.ok(allowed.includes(child.status), `${args[0]} exit ${child.status}: ${child.stderr}`);
  if (child.status === 0) assert.equal(child.stderr, "");
  assert.match(child.stdout, /^[^\n]+\n$/u, "CLI must write exactly one newline-terminated JSON record");
  const outcome = JSON.parse(child.stdout);
  if (Array.isArray(exit)) assert.equal(outcome.ok, child.status === 0, args[0]);
  return outcome;
}

async function withMcp(cwd, use, producers = tools) {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const client = new Client({ name: "fenpack-offline-acceptance", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath, args: [mcpEntry], cwd, env: localEnv(cwd, producers), stderr: "pipe",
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

function cliCall(cwd, name, input, exit, producers) {
  return cliRecord(cwd, [name, "--input-json", JSON.stringify(input)], exit, producers);
}

function packetRoutes(cwd, packet, call, producers = tools) {
  const normalize = (outcome, name, exit) => {
    assert.equal(outcome.ok, exit === 0, `${name}: ${JSON.stringify(outcome)}`);
    return exit === 0 ? outcome.result : outcome.error;
  };
  const cli = (name, input, exit = 0) => normalize(cliCall(cwd, name, { ...packet, ...input }, exit, producers), name, exit);
  const mcp = async (name, input, exit = 0) => normalize(await call(name, { ...packet, ...input }), name, exit);
  return {
    cli, mcp,
    blob: (sha256) => join(cwd, packet.directory, "sources", "blobs", sha256),
    async both(name, input, exit = 0) {
      const result = cli(name, input, exit);
      assert.deepEqual(await mcp(name, input, exit), result, name);
      return result;
    },
    async bothOutcomes(name, input) {
      const args = { ...packet, ...input };
      const outcome = cliCall(cwd, name, args, [0, 1], producers);
      assert.deepEqual(await call(name, args), outcome, name);
      return outcome;
    },
  };
}

async function readPacketViews(directory) {
  return {
    report: await readFile(join(directory, "report.md"), "utf8"),
    timeline: await readFile(join(directory, "timeline.md"), "utf8"),
  };
}

async function checkPacketViews(directory, routes, canRefresh, claimIds, report) {
  const input = { writeViews: true };
  if (!canRefresh) {
    const before = await readPacketViews(directory);
    const result = await routes.both("export", input, 2);
    assert.equal(result.code, "invalid-input");
    assert.deepEqual(await readPacketViews(directory), before);
    report.verified.push("unavailable packet-view refresh rejects on both routes and preserves the existing view bytes");
    report.blockers.push("Public export has not exposed packet-wide view refresh.");
    return;
  }
  const views = await routes.cli("export", input);
  assert.deepEqual(await readPacketViews(directory), views);
  // These are generated files in the disposable packet. Start the peer
  // refresh from missing destinations so it must publish both outputs.
  await rm(join(directory, "report.md"));
  await rm(join(directory, "timeline.md"));
  assert.deepEqual(await routes.mcp("export", input), views);
  assert.deepEqual(await readPacketViews(directory), views);
  for (const id of claimIds) {
    assert.ok(views.report.includes(`claim="${id}"`), id);
    assert.ok(views.timeline.includes(`claim="${id}"`), id);
  }
  report.verified.push("both routes persist the same packet-wide report and timeline containing the original and resumed claims");
  const guard = join(directory, ".packet-views.lock");
  await writeFile(guard, "", { flag: "wx" });
  try {
    assert.equal((await routes.both("export", input, 1)).code, "views-busy");
    assert.deepEqual(await readPacketViews(directory), views);
  } finally {
    await rm(guard);
  }
  const receipt = join(directory, "sources", "publication-dates", report.publications[0].revisionId + ".json");
  await rename(receipt, receipt + ".saved");
  try {
    await writeFile(receipt, "{", { flag: "wx" });
    assert.equal((await routes.both("export", input, 1)).code, "evidence-invalid");
    assert.deepEqual(await readPacketViews(directory), views);
  } finally {
    await rm(receipt, { force: true });
    await rename(receipt + ".saved", receipt);
  }
  assert.deepEqual(await routes.both("export", input), views);
  assert.deepEqual(await readPacketViews(directory), views);
  report.packetViews = { reportSha256: digest(views.report), timelineSha256: digest(views.timeline),
    busy: "views-busy", damagedDate: "evidence-invalid" };
  report.verified.push("both routes refuse guarded and damaged refreshes without replacing the existing views");
}

async function publicPacketChecks(root, report, fixture) {
  const discovery = cliRecord(root, ["schema"]);
  assert.ok(Array.isArray(discovery.tools), "CLI schema must contain tools");
  await withMcp(root, async ({ list }) => {
    assert.deepEqual(await list(), discovery, "CLI and MCP tool declarations differ");
  });
  report.advertisedOperations = discovery.tools.map(({ name }) => name);
  report.verified.push("CLI and stdio MCP advertise identical tool declarations");
  const required = ["init", "status", "import-search", "read-search", "ingest-onefile",
    "reindex", "query", "read", "claim", "verify", "export", "record-publication-date"];
  const missing = required.filter((name) => !report.advertisedOperations.includes(name));
  if (missing.length > 0) {
    report.blockers.push(`Missing public operations: ${missing.join(", ")}`);
    return false;
  }

  const question = "What do the synthetic Fenpack sources say about release timing and block checksums?";
  const packet = { directory: "packet" };
  const mcpPacket = { directory: "mcp-packet" };
  const initial = cliCall(root, "init", { ...packet, question });
  assert.equal(initial.ok, true);
  assert.equal(initial.result.question, question);
  assert.ok(initial.result.packetId);
  const evidence = fenpackJourney(fixture, report);
  const exportTool = discovery.tools.find(({ name }) => name === "export");
  const canRefresh = exportTool.inputSchema.properties?.writeViews?.type === "boolean";
  const initialViews = await withMcp(root, async ({ call }) => {
    assert.deepEqual(await call("status", packet), initial);
    assert.deepEqual(cliCall(root, "status", packet), initial);
    const peer = await call("init", { ...mcpPacket, question });
    assert.equal(peer.ok, true);
    assert.equal(peer.result.question, question);
    assert.ok(peer.result.packetId);
    assert.notEqual(peer.result.packetId, initial.result.packetId);
    assert.deepEqual(cliCall(root, "status", mcpPacket), peer);
    report.verified.push("successfully create with each transport and reopen with its peer");
    const routes = packetRoutes(root, packet, call);
    await evidence.initial(routes, root);
    if (!canRefresh) return null;
    const views = await routes.cli("export", { writeViews: true });
    assert.deepEqual(await readPacketViews(join(root, packet.directory)), views);
    return views;
  });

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
    assert.deepEqual(await readFile(join(destination, "packet", "manifest.json")), manifest);
    if (initialViews) {
      assert.deepEqual(await readPacketViews(join(destination, packet.directory)), initialViews);
      report.verified.push("the original guarded report and timeline survive relocation byte-for-byte");
    }
    report.verified.push("fresh processes reopen the moved packet with identical manifest bytes and reject its old path");
    const routes = packetRoutes(destination, packet, call);
    const claimIds = await evidence.resume(routes, destination);
    await checkPacketViews(join(destination, packet.directory), routes, canRefresh, claimIds, report);
  });
  return true;
}

const report = {
  status: "not-qualified",
  fixture: "synthetic-fenpack",
  advertisedOperations: [],
  verified: [],
  blockers: [],
};
let root;
try {
  const args = process.argv.slice(2);
  const control = args.length === 1 && args[0] === "--same-revision";
  const measure = args.length === 1 && args[0] === "--measure";
  assert.ok(args.length === 0 || control || measure, "Expected no arguments, --same-revision, or --measure");
  const fixture = await loadFenpack();
  for (const name of ["RESEARCH_DEFUDDLE", "RESEARCH_PANDOC"]) {
    assert.ok(tools[name] && isAbsolute(tools[name]), `Set ${name} to a qualified absolute executable path`);
    assert.match(tools[name + "_SHA256"] ?? "", /^[a-f0-9]{64}$/u, `Set ${name}_SHA256 to its approved digest`);
  }
  await mkdir(work, { recursive: true });
  root = await mkdtemp(join(work, "fenpack-"));
  const withPacket = (cwd, packet, producers, use) =>
    withMcp(cwd, ({ call }) => use(packetRoutes(cwd, packet, call, producers)), producers);
  if (measure) {
    report.fixture = "owned-onefile-and-fenpack-expansion";
    report.measurements = await measureOffline({ root, fixture, primary: tools, cliRecord, cliCall, withMcp, withPacket });
    report.status = "measured";
  } else if (control) {
    report.control = "same-raw-revision";
    await sameRevision({ root, fixture, report, primary: tools, cliCall, withPacket });
  } else {
    if (await publicPacketChecks(root, report, fixture)) {
      const identityRoot = join(root, "identity");
      await mkdir(identityRoot);
      const identity = { verified: [], blockers: [] };
      report.identity = identity;
      await sameRevision({ root: identityRoot, fixture, report: identity, primary: tools, cliCall, withPacket });
      report.verified.push(...identity.verified);
      report.blockers.push(...identity.blockers);
    }
  }
  if (!measure && report.blockers.length === 0) report.status = "qualified";
} catch (error) {
  report.failure = error instanceof Error ? error.message : String(error);
} finally {
  if (root) await rm(root, { recursive: true, force: true });
}
console.log(JSON.stringify(report));
process.exitCode = report.failure ? 1 : report.status === "not-qualified" ? 2 : 0;
