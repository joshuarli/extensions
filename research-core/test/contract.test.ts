import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Effect, Schema } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_DIRECTORY_LENGTH, MAX_QUESTION_LENGTH, STRICT_FIELDS, type ResearchError } from "../src/contract.ts";
import { invokeResearchOperation, researchErrorDocument, researchOperations, ResearchErrorSchema } from "../src/operations.ts";
import { MAX_MANIFEST_BYTES, PACKET_LAYOUT, PACKET_VERSION } from "../src/packet.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const scratch = join(repoRoot, ".work", "tmp");
let root: string;

beforeEach(async () => {
  await mkdir(scratch, { recursive: true });
  root = await mkdtemp(join(scratch, "research-contract-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function expectFailure(id: unknown, input: unknown, kind: ResearchError["kind"], code: ResearchError["code"]) {
  const result = await Effect.runPromise(Effect.result(invokeResearchOperation(id, input)));
  expect(result._tag).toBe("Failure");
  if (result._tag !== "Failure") throw new Error("expected a research operation failure");
  expect(Schema.decodeUnknownSync(ResearchErrorSchema, STRICT_FIELDS)(result.failure)).toEqual({
    kind, code, message: expect.any(String),
  });
  expect(result.failure.message.length).toBeLessThanOrEqual(256);
  expect(result.failure.message).not.toContain(root);
}

describe("research operation registry", () => {
  it("serves closed schema documents and executable examples from the registry", async () => {
    expect(researchOperations.slice(0, 2).map(({ id, effect }) => ({ id, effect }))).toEqual([
      { id: "init", effect: "write" }, { id: "status", effect: "read" },
    ]);
    const [init, status] = researchOperations;
    expect(init.inputDocument.schema).toMatchObject({
      additionalProperties: false,
      required: ["directory", "question"],
      properties: { directory: { maxLength: MAX_DIRECTORY_LENGTH }, question: { maxLength: MAX_QUESTION_LENGTH } },
    });
    expect(status.inputDocument.schema).toMatchObject({ additionalProperties: false, required: ["directory"] });
    expect(status.limits["manifestBytes"]).toBe(MAX_MANIFEST_BYTES);
    expect(init.outputDocument.schema).toEqual(status.outputDocument.schema);
    expect(status.outputDocument.schema).toMatchObject({
      additionalProperties: false, required: ["version", "packetId", "question", "createdAt"],
    });
    expect(researchErrorDocument.schema).toMatchObject({
      anyOf: [
        { additionalProperties: false, properties: { kind: { enum: ["usage"] } } },
        { additionalProperties: false, properties: { kind: { enum: ["execution"] } } },
      ],
    });
    const directory = join(root, "packet");
    const created = await Effect.runPromise(init.invoke({ ...init.examples[0], directory }));
    expect(await Effect.runPromise(status.invoke({ ...status.examples[0], directory }))).toEqual(created);
  });

  it("rejects malformed or excessive requests before any packet effect", async () => {
    const directory = join(root, "packet");
    const inherited: unknown = Object.assign(Object.create({ directory }) as object, { question: "q" });
    let getterRan = false;
    const accessor = { directory, get question() { getterRan = true; return "q"; } };
    for (const input of [
      null, [], inherited, accessor, { directory }, { directory, question: 7 }, { directory, question: " \n" },
      { directory, question: "q", unexpected: true }, { directory: "x\0y", question: "q" },
      { directory: "d".repeat(MAX_DIRECTORY_LENGTH + 1), question: "q" },
      { directory, question: "q".repeat(MAX_QUESTION_LENGTH + 1) },
    ]) {
      await expectFailure("init", input, "usage", "invalid-input");
    }
    expect(getterRan).toBe(false);
    await expectFailure("status", { directory, reveal: true }, "usage", "invalid-input");
    await expectFailure("__proto__", { directory, question: "valid" }, "usage", "unknown-operation");
    expect(await readdir(root)).toEqual([]);
  });

  it("reopens a moved portable packet in a fresh Node process", async () => {
    const directory = join(root, "packet");
    const question = "Where did the first timestamp come from?";
    const result = await Effect.runPromise(invokeResearchOperation("init", { directory, question }));
    expect(result).toEqual({
      version: PACKET_VERSION, packetId: expect.stringMatching(/^[a-f0-9-]{36}$/u),
      question, createdAt: expect.stringMatching(/Z$/u),
    });
    expect((await readdir(directory)).sort()).toEqual(Object.values(PACKET_LAYOUT).sort());
    expect(await readdir(join(directory, "sources"))).toEqual([]);
    expect(await readFile(join(directory, "claims.jsonl"), "utf8")).toBe("");
    const manifestText = await readFile(join(directory, "manifest.json"), "utf8");
    expect(manifestText).not.toContain(directory);
    expect(JSON.parse(manifestText)).toEqual(result);

    const moved = join(root, "moved");
    await rename(directory, moved);
    const stdout = execFileSync(process.execPath, [
      "--input-type=module", "--eval",
      `import { Effect } from "effect";
       const [operationsURL, directory] = process.argv.slice(1);
       const { invokeResearchOperation } = await import(operationsURL);
       const result = await Effect.runPromise(invokeResearchOperation("status", { directory }));
       process.stdout.write(JSON.stringify(result) + "\\n");`,
      new URL("../src/operations.ts", import.meta.url).href, moved,
    ], { cwd: repoRoot, encoding: "utf8", timeout: 5_000 });
    expect(JSON.parse(stdout)).toEqual(result);
    expect(await readFile(join(moved, "manifest.json"), "utf8")).toBe(manifestText);
  });

  it("reopens a maximum-length question even when JSON escaping increases its size", async () => {
    const directory = join(root, "packet");
    const question = "\0".repeat(MAX_QUESTION_LENGTH);
    const manifest = await Effect.runPromise(invokeResearchOperation("init", { directory, question }));
    expect(manifest.question).toBe(question);
    const bytes = await readFile(join(directory, PACKET_LAYOUT.manifest));
    expect(bytes.length).toBeLessThanOrEqual(MAX_MANIFEST_BYTES);
    expect(await Effect.runPromise(invokeResearchOperation("status", { directory }))).toEqual(manifest);
  });

  it("keeps one initializer and preserves existing files", async () => {
    const directory = join(root, "packet");
    const results = await Promise.all(["first", "second"].map((question) =>
      Effect.runPromise(Effect.result(invokeResearchOperation("init", { directory, question }))),
    ));
    const failures = results.filter((result) => result._tag === "Failure");
    const successes = results.filter((result) => result._tag === "Success");
    expect(failures).toHaveLength(1);
    expect(successes).toHaveLength(1);
    expect(failures[0]?.failure.code).toBe("packet-exists");
    expect(await Effect.runPromise(invokeResearchOperation("status", { directory }))).toEqual(successes[0]?.success);

    const existing = join(root, "existing");
    await mkdir(existing);
    await writeFile(join(existing, "sentinel"), "keep me");
    await expectFailure("init", { directory: existing, question: "q" }, "execution", "packet-exists");
    expect(await readdir(existing)).toEqual(["sentinel"]);
    expect(await readFile(join(existing, "sentinel"), "utf8")).toBe("keep me");
  });

  it("distinguishes missing, incomplete, corrupt, and oversized packets", async () => {
    const directory = join(root, "packet");
    await expectFailure("status", { directory }, "execution", "packet-not-found");
    await expectFailure("init", { directory: join(directory, "nested"), question: "q" }, "execution", "packet-io");
    await Effect.runPromise(invokeResearchOperation("init", { directory, question: "q" }));
    const manifest = join(directory, PACKET_LAYOUT.manifest);
    const initial = await readFile(manifest, "utf8");
    await rm(manifest);
    await expectFailure("status", { directory }, "execution", "packet-incomplete");
    await writeFile(manifest, initial.replace('"version": 1', '"version": 99'));
    await expectFailure("status", { directory }, "execution", "packet-invalid");
    await writeFile(manifest, " ".repeat(MAX_MANIFEST_BYTES + 1));
    await expectFailure("status", { directory }, "execution", "packet-invalid");
    await rm(manifest);
    const other = join(root, "other.json");
    await writeFile(other, initial);
    await symlink(other, manifest);
    await expectFailure("status", { directory }, "execution", "packet-invalid");
  });
});
