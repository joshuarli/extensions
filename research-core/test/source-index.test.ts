import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createPacket, PACKET_LAYOUT } from "../src/packet.ts";
import { querySourceIndex, rebuildSourceIndex, type SourceIndexQuery } from "../src/store/source-index.ts";
import {
  archiveSourceDerivative, archiveSourceRevision, readSourceDerivative, readSourceDerivativePassage,
  readSourceRevision, type SourceRevision,
} from "../src/store/source-revisions.ts";

const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const header = Buffer.from("%PDF-1.7\n\x00\xffRAW_ONLY\n", "latin1");
const extractor = { name: "fixture-pdf-text", version: "1.0.0" };
let scratch: string;
let packet: string;
let index: string;

beforeEach(async () => {
  await mkdir(".work", { recursive: true });
  scratch = await realpath(await mkdtemp(".work/research-derivatives-"));
  packet = join(scratch, "packet");
  await createPacket(packet, "What did the archives say about bzip?");
  index = join(packet, "index.sqlite");
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

async function archive(slug: string, payload: string) {
  const raw = Buffer.concat([header, Buffer.from(payload)]);
  const source = await archiveSourceRevision(packet, { sourceUrl: "https://example.test/" + slug, bytes: raw });
  // This registered fixture extractor decodes the payload following its binary sentinel.
  const decoded = new TextDecoder("utf-8", { fatal: true }).decode(raw.subarray(header.length));
  const text = Buffer.from(decoded.replaceAll("\r\n", "\n"));
  const derivative = await archiveSourceDerivative(packet, derivativeInput(source, text));
  return { source, raw, derivative };
}

function derivativeInput(source: SourceRevision, bytes: Buffer, version = extractor.version) {
  return { revisionId: source.revisionId, rawSha256: source.sha256, expectedSha256: digest(bytes),
    extractor: { ...extractor, version }, bytes };
}

async function search(text: string, filters: Omit<SourceIndexQuery, "text"> = {}) {
  const result = await querySourceIndex(packet, { text, ...filters });
  if (result.kind !== "complete") throw new Error("No fresh index: " + result.kind);
  return result.passages;
}

it("indexes only verified UTF-8 from exact binary revisions and rebuilds identical quotes", async () => {
  const manifest = await readFile(join(packet, PACKET_LAYOUT.manifest));
  const first = await archive("archive", "Café bzip archive.\r\nSecond bzip line.\r\n");
  const second = await archive("decoder", "This is a bzip decoder.\n");
  const { source, raw, derivative } = first;
  const bytes = Buffer.from("Café bzip archive.\nSecond bzip line.\n");
  expect(await readSourceRevision(packet, source.revisionId)).toEqual({ revision: source, bytes: raw });
  expect(await readSourceDerivative(packet, derivative.derivativeId)).toEqual({ source, derivative, bytes });

  expect(await querySourceIndex(packet, { text: "bzip" })).toEqual({ kind: "index-missing" });
  expect(await rebuildSourceIndex(packet)).toEqual({ derivatives: 2, passages: 3 });
  const matches = await search("bzip");
  expect(matches).toHaveLength(3);
  expect(await search("RAW_ONLY")).toEqual([]);
  expect(await search('bzip" OR "decoder')).toEqual([]);
  expect(await search("bzip", { limit: 1 })).toEqual(matches.slice(0, 1));
  expect(await search("bzip", { sourceId: source.sourceId })).toHaveLength(2);
  expect(await search("bzip", { revisionId: second.source.revisionId })).toHaveLength(1);
  expect(await search("bzip", { extractor: { ...extractor, version: "2.0.0" } })).toEqual([]);
  const invalid = { text: "bzip", publishedAfter: "2020-01-01" };
  await expect(querySourceIndex(packet, invalid)).rejects.toThrow();
  await expect(querySourceIndex(packet, { text: "bzip", limit: 21 })).rejects.toThrow();
  await expect(querySourceIndex(packet, { text: "bzip".repeat(100) })).rejects.toThrow();

  const firstMatch = matches.find((match) => match.passage === "Café bzip archive.");
  expect(firstMatch).toMatchObject({
    sourceId: source.sourceId, revisionId: source.revisionId, rawSha256: source.sha256,
    derivativeId: derivative.derivativeId, sha256: derivative.sha256, extractor,
    startByte: 0, endByte: Buffer.byteLength("Café bzip archive."),
  });
  expect(firstMatch).not.toHaveProperty("date");
  if (firstMatch === undefined) throw new Error("Missing archive match");
  expect(await readSourceDerivativePassage(packet, firstMatch)).toEqual(firstMatch);
  await expect(readSourceDerivativePassage(packet, { ...firstMatch, startByte: 4 })).rejects.toThrow();

  await rm(index);
  expect(await querySourceIndex(packet, { text: "bzip" })).toEqual({ kind: "index-missing" });
  await rebuildSourceIndex(packet);
  expect(await search("bzip")).toEqual(matches);
  expect(await readFile(join(packet, PACKET_LAYOUT.manifest))).toEqual(manifest);
});

it("keeps prior locators readable after re-extraction and flags the obsolete index", async () => {
  const { source, derivative } = await archive("archive", "First bzip edition.");
  await rebuildSourceIndex(packet);
  const [prior] = await search("bzip");
  if (prior === undefined) throw new Error("Missing prior quote");

  const next = derivativeInput(source, Buffer.from("Second bzip edition."));
  const updated = await archiveSourceDerivative(packet, next);
  expect(await archiveSourceDerivative(packet, next)).toEqual(updated);
  expect(updated.derivativeId).not.toBe(derivative.derivativeId);
  expect(updated.revisionId).toBe(derivative.revisionId);
  expect(updated.extractor).toEqual(derivative.extractor);
  const reversioned = await archiveSourceDerivative(packet, { ...next, extractor: { ...extractor, version: "2.0.1" } });
  expect(reversioned.sha256).toBe(updated.sha256);
  expect(reversioned.derivativeId).not.toBe(updated.derivativeId);
  expect(await querySourceIndex(packet, { text: "bzip" })).toEqual({ kind: "index-stale" });
  expect(await readSourceDerivativePassage(packet, prior)).toEqual(prior);

  await rebuildSourceIndex(packet);
  expect(await search("bzip", { derivativeId: derivative.derivativeId })).toEqual([prior]);
  expect(await search("bzip", { extractor: reversioned.extractor })).toMatchObject([{ passage: "Second bzip edition." }]);
  expect(await readdir(join(packet, PACKET_LAYOUT.sources, "blobs"))).toHaveLength(3);
});

it("rejects wrong derivative and raw checksums, corrupt text, and a forged index quote", async () => {
  const { source, derivative, raw } = await archive("archive", "Café original bzip passage.");
  const input = derivativeInput(source, Buffer.from("Different passage."));
  const falseSha256 = "0".repeat(64);
  await expect(archiveSourceDerivative(packet, { ...input, expectedSha256: falseSha256 })).rejects.toThrow(/digest mismatch/);
  await expect(archiveSourceDerivative(packet, { ...input, rawSha256: falseSha256 })).rejects.toThrow(/raw revision mismatch/);
  await expect(archiveSourceDerivative(packet, derivativeInput(source, Buffer.from([0xff])))).rejects.toThrow(/utf-8/i);
  expect(await readdir(join(packet, PACKET_LAYOUT.sources, "derivatives"))).toEqual([derivative.derivativeId + ".json"]);
  await rebuildSourceIndex(packet);
  const canonicalIndex = await readFile(index);
  const blobs = join(packet, PACKET_LAYOUT.sources, "blobs");

  await writeFile(join(blobs, source.sha256), Buffer.alloc(raw.length));
  await expect(readSourceDerivative(packet, derivative.derivativeId)).rejects.toThrow(/corrupt archived source/);
  await writeFile(join(blobs, source.sha256), raw);
  const text = await readFile(join(blobs, derivative.sha256));
  await writeFile(join(blobs, derivative.sha256), Buffer.alloc(text.length));
  await expect(search("bzip")).rejects.toThrow(/corrupt derivative/);
  await expect(rebuildSourceIndex(packet)).rejects.toThrow(/corrupt derivative/);
  expect(await readFile(index)).toEqual(canonicalIndex);
  await writeFile(join(blobs, derivative.sha256), text);

  const database = new DatabaseSync(index);
  try {
    database.prepare("UPDATE passages SET body = ?").run("A forged bzip quote.");
  } finally {
    database.close();
  }
  await expect(search("bzip")).rejects.toThrow(/differs from canonical passage/);
});

it("splits an overlong line at a UTF-8 byte boundary", async () => {
  const { derivative } = await archive("archive", "x".repeat(4095) + "π bzip");
  expect(await rebuildSourceIndex(packet)).toEqual({ derivatives: 1, passages: 2 });
  expect(await search("bzip")).toMatchObject([
    { derivativeId: derivative.derivativeId, startByte: 4095, endByte: 4102, passage: "π bzip" },
  ]);
});

it("retains a concurrent source and derivative written while an older index is staging", async () => {
  await archive("first", "First bzip passage.");
  const child = spawn(process.execPath, ["--input-type=module", "-e", String.raw`
    import fs from "node:fs/promises";
    import { once } from "node:events";
    import { syncBuiltinESMExports } from "node:module";
    const [module, packet] = process.argv.slice(1);
    const rename = fs.rename;
    fs.rename = async (from, to) => {
      const proceed = once(process.stdin, "data");
      console.log("before publication");
      await proceed;
      return rename(from, to);
    };
    syncBuiltinESMExports();
    const { rebuildSourceIndex } = await import(module);
    await rebuildSourceIndex(packet);
  `, new URL("../src/store/source-index.ts", import.meta.url).href, packet], { stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (part: string) => { stderr += part; });
  const exited = once(child, "exit");
  try {
    await Promise.race([
      once(child.stdout, "data").then(([chunk]) => { expect(String(chunk)).toBe("before publication\n"); }),
      exited.then(() => { throw new Error("Indexer exited before publication: " + stderr); }),
    ]);
    const next = await archive("second", "Second bzip passage.");
    child.stdin.end("publish\n");
    const [code] = await exited;
    expect(code, stderr).toBe(0);
    expect(await querySourceIndex(packet, { text: "bzip" })).toEqual({ kind: "index-stale" });
    expect((await readSourceRevision(packet, next.source.revisionId))?.bytes).toEqual(next.raw);
    expect((await readSourceDerivative(packet, next.derivative.derivativeId))?.derivative).toEqual(next.derivative);
    await rebuildSourceIndex(packet);
    expect((await search("bzip")).map((match) => match.passage).sort()).toEqual(["First bzip passage.", "Second bzip passage."]);
  } finally {
    if (child.exitCode === null) child.kill();
  }
});
