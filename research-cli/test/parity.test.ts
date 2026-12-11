import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ErrorCode, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { Schema } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  MAX_DIRECTORY_LENGTH, MAX_QUESTION_LENGTH, PacketDirectorySchema, ResearchQuestionSchema,
} from "../../research-core/src/contract.ts";
import { createPacket } from "../../research-core/src/packet.ts";

const cli = fileURLToPath(new URL("../../cli/src/cli.ts", import.meta.url));
const server = fileURLToPath(new URL("../../research-mcp/src/stdio.ts", import.meta.url));
const question = "How did bzip2's file format evolve?";
const shortDeadline = { timeout: 4_000 };
const validator = new AjvJsonSchemaValidator();
const lengthBoundaries = [
  { encoding: "ASCII", character: "q", offset: -1 },
  { encoding: "ASCII", character: "q", offset: 0 },
  { encoding: "ASCII", character: "q", offset: 1 },
  { encoding: "astral", character: "🧪", offset: -1 },
  { encoding: "astral", character: "🧪", offset: 0 },
  { encoding: "astral", character: "🧪", offset: 1 },
];

function validatorFor({ properties, required, ...schema }: Tool["inputSchema"]) {
  return validator.getValidator({
    ...schema,
    ...(properties === undefined ? {} : { properties }),
    ...(required === undefined ? {} : { required }),
  });
}

let directory: string;
let client: Client | undefined;
let mcpStderr: string;
let mcpProtocolErrors: Error[];

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "research-transports-"));
  mcpStderr = "";
  mcpProtocolErrors = [];
});

afterEach(async () => {
  try {
    await client?.close();
    expect(mcpStderr).toBe("");
    expect(mcpProtocolErrors).toEqual([]);
  } finally {
    client = undefined;
    await rm(directory, { force: true, recursive: true });
  }
});

function run(...args: string[]) {
  const child = spawnSync(process.execPath, [cli, ...args], {
    cwd: directory, env: { HOME: directory }, encoding: "utf8", ...shortDeadline,
  });
  expect(child.error).toBeUndefined();
  expect(child.signal).toBeNull();
  return child;
}

function record(args: string[], exit: number): unknown {
  const child = run("research", ...args);
  expect(child.status).toBe(exit);
  if (exit === 0) expect(child.stderr).toBe("");
  else expect(child.stderr).toMatch(/^dl research[^\n]*: /);
  const [line, leftover] = child.stdout.split("\n");
  expect(leftover).toBe("");
  expect(child.stdout.split("\n")).toHaveLength(2);
  const output: unknown = JSON.parse(line ?? "");
  return output;
}

async function connect() {
  const transport = new StdioClientTransport({
    command: process.execPath, args: [server], cwd: directory, env: { HOME: directory }, stderr: "pipe",
  });
  transport.stderr?.on("data", (chunk: Buffer) => { mcpStderr += chunk.toString(); });
  client = new Client({ name: "research-parity-test", version: "1.0.0" });
  // The SDK reports unframed stdout through onerror, even when a later request succeeds.
  client.onerror = (error) => { mcpProtocolErrors.push(error); };
  await client.connect(transport, shortDeadline);
  return client;
}

async function call(mcp: Client, name: string, args: Record<string, unknown>, isError = false) {
  const answer = await mcp.callTool({ name, arguments: args }, undefined, shortDeadline);
  expect(answer["isError"]).toBe(isError);
  expect(answer["content"]).toEqual([{ type: "text", text: JSON.stringify(answer["structuredContent"]) }]);
  return answer["structuredContent"];
}

describe("dl research and the MCP stdio peer", () => {
  it("offers research from the root and preserves existing Onefile dispatch", () => {
    const root = run("--help");
    expect(root.status).toBe(0);
    expect(root.stdout).toMatch(/^  research\s+create and inspect/m);
    const onefile = run("onefile", "--help");
    expect(onefile.status).toBe(0);
    expect(onefile.stdout).toContain("onefile");
  });

  it("makes command help discoverable without creating a packet", async () => {
    const help = run("research");
    expect(help.status).toBe(0);
    expect(help.stderr).toBe("");
    expect(help.stdout).toMatch(/init.*\n\s*--directory.*\n\s*--question/);
    expect(help.stdout).toContain("dl research status --input-json");
    const nested = run("research", "init", "--help");
    expect(nested.status).toBe(0);
    expect(nested.stdout).toContain("dl research init --input-json");
    await expect(readdir(directory)).resolves.toEqual([]);
  });

  it("discovers identical input and output schemas and validates the advertised examples", async () => {
    const mcp = await connect();
    const listed = await mcp.listTools(undefined, shortDeadline);
    expect(record(["schema"], 0)).toEqual(listed);
    expect(listed.tools.map((tool) => tool.name)).toEqual([
      "init", "status", "import-search", "read-search", "ingest-onefile", "reindex", "record-publication-date", "query",
      "read", "claim", "verify", "export", "fetch", "search",
    ]);
    const init = listed.tools.find((tool) => tool.name === "init")!;
    const status = listed.tools.find((tool) => tool.name === "status")!;
    const initExample = { directory: "packet", question };
    const statusExample = { directory: "packet" };
    expect(init.inputSchema["examples"]).toEqual([initExample]);
    expect(status.inputSchema["examples"]).toEqual([statusExample]);
    const validInput = validatorFor(init.inputSchema);
    expect(validInput(initExample).valid).toBe(true);
    expect(validInput({ ...initExample, extra: 1 }).valid).toBe(false);
    expect(validatorFor(status.inputSchema)(statusExample).valid).toBe(true);
    expect(init.outputSchema).toBeDefined();
    const validOutput = validatorFor(init.outputSchema!);
    expect(validOutput({ ok: true, result: { question } }).valid).toBe(false);
    expect(init.annotations?.readOnlyHint).toBe(false);
    expect(status.annotations?.readOnlyHint).toBe(true);
    const exportTool = listed.tools.find((tool) => tool.name === "export")!;
    const validExport = validatorFor(exportTool.inputSchema);
    expect(exportTool.annotations?.readOnlyHint).toBe(false);
    expect(validExport({ directory: "packet", id: "history" }).valid).toBe(true);
    expect(validExport({ directory: "packet", writeViews: true }).valid).toBe(true);
    expect(validExport({ directory: "packet", writeViews: false }).valid).toBe(false);
    expect(validExport({ directory: "packet", writeViews: "true" }).valid).toBe(false);
    const annotation = listed.tools.find((tool) => tool.name === "record-publication-date")!;
    const query = listed.tools.find((tool) => tool.name === "query")!;
    expect(annotation.annotations?.readOnlyHint).toBe(false);
    expect(query.annotations?.readOnlyHint).toBe(true);
    for (const tool of [annotation, query]) {
      const valid = validatorFor(tool.inputSchema);
      const examples = Schema.decodeUnknownSync(Schema.Array(Schema.Unknown))(tool.inputSchema["examples"]);
      expect(examples.length).toBeGreaterThan(0);
      for (const example of examples) expect(valid(example).valid).toBe(true);
    }
    const validQuery = validatorFor(query.inputSchema);
    expect(validQuery({ directory: "packet", text: "bzip", publication: {} }).valid).toBe(false);
    expect(validQuery({ directory: "packet", text: "bzip", publication: { from: "2001-04-01", extra: true } }).valid).toBe(false);
    const validQueryOutput = validatorFor(query.outputSchema!);
    const noMatch = { kind: "complete", passages: [] };
    const coverage = { scope: "known-publication-dates", undatedMatchingRevisionsExcluded: 1 };
    expect(validQueryOutput({ ok: true, result: noMatch }).valid).toBe(true);
    expect(validQueryOutput({ ok: true, result: { ...noMatch, publicationCoverage: coverage } }).valid).toBe(true);
    expect(validQueryOutput({ ok: true, result: { ...noMatch,
      publicationCoverage: { ...coverage, undatedMatchingRevisionsExcluded: 257 } } }).valid).toBe(false);
    expect(validQueryOutput({ ok: true, result: { kind: "index-missing", publicationCoverage: coverage } }).valid).toBe(false);
  });

  it("creates through the documented CLI init and reopens through MCP", async () => {
    const mcp = await connect();
    const original = record(["--json", "init", "--input-json", JSON.stringify({ directory: "packet", question })], 0);
    expect(original).toMatchObject({ ok: true, result: { question, version: 1, packetId: expect.any(String) } });
    expect(await call(mcp, "status", { directory: "packet" })).toEqual(original);
  });

  it("runs the documented CLI JSON status example against a saved packet", async () => {
    const packet = await createPacket(join(directory, "packet"), question);
    expect(record(["status", "--input-json", '{"directory":"packet"}'], 0)).toEqual({ ok: true, result: packet });
  });

  it("creates through MCP and reopens through CLI with field options", async () => {
    const mcp = await connect();
    const packet = { directory: "mcp-packet", question };
    const original = await call(mcp, "init", packet);
    expect(record(["status", "--directory=mcp-packet", "--"], 0)).toEqual(original);
  });

  it("agrees on execution failures and preserves the existing packet", async () => {
    const mcp = await connect();
    const packet = { directory: "mcp-packet", question };
    await call(mcp, "init", packet);
    const manifest = await readFile(join(directory, packet.directory, "manifest.json"), "utf8");
    const error = record(["init", "--directory", packet.directory, "--question", question], 1);
    expect(error).toMatchObject({ ok: false, error: { kind: "execution", code: "packet-exists" } });
    expect(await call(mcp, "init", packet, true)).toEqual(error);
    await expect(readFile(join(directory, packet.directory, "manifest.json"), "utf8")).resolves.toBe(manifest);
  });

  it.each(lengthBoundaries)("checks the $encoding question length at limit $offset", async ({ character, offset }) => {
    const mcp = await connect();
    const listed = await mcp.listTools(undefined, shortDeadline);
    const init = listed.tools.find((tool) => tool.name === "init")!;
    const accepted = offset <= 0;
    const input = { directory: "packet", question: character.repeat(MAX_QUESTION_LENGTH + offset) };
    expect(validatorFor(init.inputSchema)(input).valid).toBe(accepted);
    expect(Schema.is(ResearchQuestionSchema)(input.question)).toBe(accepted);
    const outcome = record(["init", "--input-json", JSON.stringify(input)], accepted ? 0 : 2);
    if (accepted) {
      expect(outcome).toMatchObject({ ok: true, result: { question: input.question } });
      expect(validatorFor(init.outputSchema!)(outcome).valid).toBe(true);
      const createdByMcp = await call(mcp, "init", { ...input, directory: "mcp-packet" });
      expect(createdByMcp).toMatchObject({ ok: true, result: { question: input.question } });
      expect(await call(mcp, "status", { directory: input.directory })).toEqual(outcome);
    } else {
      expect(outcome).toMatchObject({ ok: false, error: { kind: "usage", code: "invalid-input" } });
      expect(await call(mcp, "init", input, true)).toEqual(outcome);
      await expect(readdir(directory)).resolves.toEqual([]);
    }
  });

  it.each(lengthBoundaries)("checks the $encoding directory length at limit $offset", async ({ character, offset }) => {
    const mcp = await connect();
    const listed = await mcp.listTools(undefined, shortDeadline);
    const init = listed.tools.find((tool) => tool.name === "init")!;
    const status = listed.tools.find((tool) => tool.name === "status")!;
    const length = MAX_DIRECTORY_LENGTH + offset;
    // The long spelling resolves to a short directory so only the contract limit is exercised.
    const prefix = `${character}/../`.repeat(Math.floor((length - 1) / 5));
    const path = prefix + "p".repeat(length - [...prefix].length);
    expect([...path]).toHaveLength(length);
    const accepted = offset <= 0;
    const input = { directory: path, question };
    expect(validatorFor(init.inputSchema)(input).valid).toBe(accepted);
    expect(validatorFor(status.inputSchema)({ directory: path }).valid).toBe(accepted);
    expect(Schema.is(PacketDirectorySchema)(path)).toBe(accepted);
    const outcome = record(["init", "--input-json", JSON.stringify(input)], accepted ? 0 : 2);
    if (accepted) {
      expect(outcome).toMatchObject({ ok: true, result: { question } });
      expect(await call(mcp, "status", { directory: path })).toEqual(outcome);
    } else {
      expect(outcome).toMatchObject({ ok: false, error: { kind: "usage", code: "invalid-input" } });
      expect(await call(mcp, "init", input, true)).toEqual(outcome);
      await expect(readdir(directory)).resolves.toEqual([]);
    }
  });

  it("keeps filesystem component limits distinct from the input schema", async () => {
    const mcp = await connect();
    const input = { directory: "🧪".repeat(MAX_DIRECTORY_LENGTH), question };
    expect(Schema.is(PacketDirectorySchema)(input.directory)).toBe(true);
    const outcome = record(["init", "--input-json", JSON.stringify(input)], 1);
    expect(outcome).toMatchObject({ ok: false, error: { kind: "execution", code: "packet-io" } });
    expect(await call(mcp, "init", input, true)).toEqual(outcome);
    await expect(readdir(directory)).resolves.toEqual([]);
  });

  it.each([
    ["unknown field", { directory: "packet", question, extra: true }],
    ["wrong type", { directory: "packet", question: 5 }],
    ["missing required field", { directory: "packet" }],
    ["prototype key", { directory: "packet", question, ["__proto__"]: null }],
  ])("rejects %s before either init can write", async (_label, input) => {
    const mcp = await connect();
    const failure = record(["init", "--input-json", JSON.stringify(input)], 2);
    expect(failure).toMatchObject({ ok: false, error: { kind: "usage", code: "invalid-input" } });
    expect(await call(mcp, "init", input, true)).toEqual(failure);
    await expect(readdir(directory)).resolves.toEqual([]);
  });

  it.each([
    ["malformed JSON", ["--input-json", '{"directory":']],
    ["mixed input forms", ["--input-json", "{}", "--directory", "packet"]],
    ["duplicate field options", ["--directory=packet", "--directory=other", "--question", question]],
  ])("rejects %s before CLI init can write", async (_label, args) => {
    expect(record(["init", ...args], 2)).toMatchObject({ ok: false });
    await expect(readdir(directory)).resolves.toEqual([]);
  });

  it("includes the same typed outcome for an unknown MCP tool in protocol error data", async () => {
    const mcp = await connect();
    const failure = record(["missing"], 2);
    expect(failure).toMatchObject({ ok: false, error: { kind: "usage", code: "unknown-operation" } });
    await expect(mcp.callTool({ name: "missing" }, undefined, shortDeadline))
      .rejects.toMatchObject({ code: ErrorCode.InvalidParams, data: failure });
    await expect(readdir(directory)).resolves.toEqual([]);
  });
});
