import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPacket, openPacket, PACKET_LAYOUT } from "../src/packet.ts";
import { archiveSourceRevision, maxSourceBytes, readSourcePassage, readSourceRevision } from "../src/store/source-revisions.ts";

const sourceUrl = "https://example.test/source";
const sourceBytes = Buffer.from("aπz\n");
const storeModule = new URL("../src/store/source-revisions.ts", import.meta.url).href;

let scratch: string;
let packet: string;
let sources: string;

beforeEach(async () => {
  await mkdir(".work", { recursive: true });
  scratch = await realpath(await mkdtemp(".work/research-source-"));
  packet = join(scratch, "packet");
  await createPacket(packet, "What changed in the source?");
  sources = join(packet, PACKET_LAYOUT.sources);
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

function writer(program: string, ...args: string[]): ChildProcessWithoutNullStreams {
  return spawn(process.execPath, ["--input-type=module", "-e", program, storeModule, packet, ...args], {
    cwd: scratch,
    stdio: "pipe",
  });
}

async function finished(child: ChildProcessWithoutNullStreams): Promise<{
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}> {
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (part: string) => { stdout += part; });
  child.stderr.setEncoding("utf8").on("data", (part: string) => { stderr += part; });
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

describe("packet source revisions", () => {
  it("preserves exact bytes and stable passage identity across retries and changed revisions", async () => {
    const manifest = await readFile(join(packet, PACKET_LAYOUT.manifest));
    const first = await archiveSourceRevision(packet, { sourceUrl, bytes: sourceBytes });
    const retry = await archiveSourceRevision(packet, {
      sourceUrl: "https://EXAMPLE.test:443/source#section",
      bytes: new Uint8Array(sourceBytes),
      expectedSha256: first.sha256,
    });
    const other = await archiveSourceRevision(packet, { sourceUrl: sourceUrl + "?other", bytes: sourceBytes });
    const changed = await archiveSourceRevision(packet, { sourceUrl, bytes: Buffer.from("aσz\n") });
    expect(retry).toEqual(first);
    expect(other.sourceId).not.toBe(first.sourceId);
    expect(other.revisionId).not.toBe(first.revisionId);
    expect(changed.sourceId).toBe(first.sourceId);
    expect(changed.revisionId).not.toBe(first.revisionId);
    expect((await readdir(join(sources, "blobs"))).sort()).toEqual([first.sha256, changed.sha256].sort());
    expect((await readdir(join(sources, "revisions"))).sort()).toEqual(
      [first, other, changed].map(({ revisionId }) => revisionId + ".json").sort(),
    );
    expect(await readSourceRevision(packet, first.revisionId)).toEqual({ revision: first, bytes: sourceBytes });
    const range = { revisionId: first.revisionId, startByte: 1, endByte: 3 };
    const passage = await readSourcePassage(packet, range);
    expect(passage).toMatchObject({ range, text: "π" });
    expect(await readSourcePassage(packet, range)).toEqual(passage);
    expect((await readSourcePassage(packet, { ...range, revisionId: changed.revisionId }))?.passageId)
      .not.toBe(passage?.passageId);
    await expect(readSourcePassage(packet, { ...range, endByte: 2 })).rejects.toThrow();
    await expect(readSourcePassage(packet, { ...range, endByte: 100 })).rejects.toThrow(/exceeds/);
    expect(await readFile(join(packet, PACKET_LAYOUT.manifest))).toEqual(manifest);
    await expect(openPacket(packet)).resolves.toMatchObject({ version: 1 });
  });

  it("rejects wrong digests, unsafe fields and incomplete packets before publication", async () => {
    await expect(archiveSourceRevision(packet, {
      sourceUrl, bytes: sourceBytes, expectedSha256: "0".repeat(64),
    })).rejects.toThrow(/digest mismatch/);
    await expect(archiveSourceRevision(packet, {
      sourceUrl: "https://user:secret@example.test/", bytes: sourceBytes,
    })).rejects.toThrow(/without credentials/);
    await expect(archiveSourceRevision(packet, {
      sourceUrl: "https://example.test/" + "x".repeat(4096), bytes: sourceBytes,
    })).rejects.toThrow(/Invalid source URL/);
    await expect(archiveSourceRevision(packet, { sourceUrl, bytes: new Uint8Array(maxSourceBytes + 1) }))
      .rejects.toThrow(/byte limit/);
    await expect(readSourceRevision(packet, "../manifest.json")).rejects.toThrow(/digest/);
    expect(await readdir(sources)).toEqual([]);
    const incomplete = join(scratch, "incomplete");
    await mkdir(incomplete);
    await expect(archiveSourceRevision(incomplete, { sourceUrl, bytes: sourceBytes })).rejects.toThrow(/missing/);
    expect(await readdir(incomplete)).toEqual([]);
  });

  it("rejects credential query fields before publishing a revision and preserves ordinary query fields", async () => {
    for (const suffix of ["?api_key=fixture-marker", "#access_token=fixture-marker"]) {
      await expect(archiveSourceRevision(packet, { sourceUrl: sourceUrl + suffix, bytes: sourceBytes }))
        .rejects.toThrow(/without credentials/);
      expect(await readdir(sources)).toEqual([]);
    }
    const publicUrl = sourceUrl + "?edition=2";
    const revision = await archiveSourceRevision(packet, { sourceUrl: publicUrl + "#excerpt", bytes: sourceBytes });
    expect(revision.sourceUrl).toBe(publicUrl);
    expect(await readSourceRevision(packet, revision.revisionId)).toEqual({ revision, bytes: sourceBytes });
  });

  it("refuses tampered bytes and symlink destinations", async () => {
    const record = await archiveSourceRevision(packet, { sourceUrl, bytes: sourceBytes });
    const blob = join(sources, "blobs", record.sha256);
    await writeFile(blob, Buffer.alloc(sourceBytes.length));
    await expect(readSourceRevision(packet, record.revisionId)).rejects.toThrow(/corrupt/);
    await expect(archiveSourceRevision(packet, { sourceUrl, bytes: sourceBytes })).rejects.toThrow(/Conflicting bytes/);
    expect(await readFile(blob)).toEqual(Buffer.alloc(sourceBytes.length));
    await rm(blob);
    await expect(readSourceRevision(packet, record.revisionId)).rejects.toThrow(/Missing/);

    const outside = join(scratch, "outside");
    await mkdir(outside);
    await rm(join(sources, "blobs"), { recursive: true });
    await symlink(outside, join(sources, "blobs"));
    await expect(archiveSourceRevision(packet, { sourceUrl, bytes: sourceBytes })).rejects.toThrow();
    await expect(readSourceRevision(packet, record.revisionId)).rejects.toThrow();
    expect(await readdir(outside)).toEqual([]);
  });

  it("preserves opaque binary data and refuses a changed revision record", async () => {
    const bytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0, 0xff]);
    const revision = await archiveSourceRevision(packet, { sourceUrl, bytes });
    expect(await readSourceRevision(packet, revision.revisionId)).toEqual({ revision, bytes });
    await expect(readSourcePassage(packet, { revisionId: revision.revisionId, startByte: 5, endByte: 6 }))
      .rejects.toThrow();
    const record = join(sources, "revisions", revision.revisionId + ".json");
    await writeFile(record, JSON.stringify({ ...revision, byteLength: bytes.length + 1 }) + "\n");
    await expect(readSourceRevision(packet, revision.revisionId)).rejects.toThrow(/bounded regular file|corrupt/);
    await expect(archiveSourceRevision(packet, { sourceUrl, bytes })).rejects.toThrow(/Conflicting bytes/);
  });

  it("reopens after an independent writer dies before publishing the revision", async () => {
    const child = writer(String.raw`
      import fs from "node:fs/promises";
      import { writeSync } from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      import { basename, dirname } from "node:path";
      const [module, packet] = process.argv.slice(1);
      const link = fs.link;
      fs.link = async (from, to) => {
        if (basename(dirname(to)) === "revisions") {
          writeSync(1, basename(to, ".json") + "\n");
          process.kill(process.pid, "SIGKILL");
        }
        return link(from, to);
      };
      syncBuiltinESMExports();
      const { archiveSourceRevision } = await import(module);
      await archiveSourceRevision(packet, {
        sourceUrl: "https://example.test/source", bytes: Buffer.from("aπz\n"),
      });
    `);
    child.stdin.end();
    const result = await finished(child);
    expect(result.signal, result.stderr).toBe("SIGKILL");
    const revisionId = result.stdout.trim();
    expect(revisionId).toMatch(/^[a-f0-9]{64}$/u);
    const digest = createHash("sha256").update(sourceBytes).digest("hex");
    expect(await readdir(join(sources, "blobs"))).toEqual([digest]);
    const interrupted = await readdir(join(sources, "revisions"));
    expect(interrupted).toHaveLength(1);
    expect(interrupted[0]).toMatch(/^\.staged-/u);
    expect(await readSourceRevision(packet, revisionId)).toBeNull();
    const retry = await archiveSourceRevision(packet, { sourceUrl, bytes: sourceBytes });
    expect(retry.revisionId).toBe(revisionId);
    expect(await readSourceRevision(packet, revisionId)).toEqual({ revision: retry, bytes: sourceBytes });
    expect(await readdir(join(sources, "blobs"))).toEqual([digest]);
  });

  it("keeps both independent writers' revisions and a single shared blob", async () => {
    const program = String.raw`
      import { once } from "node:events";
      import fs from "node:fs/promises";
      import { syncBuiltinESMExports } from "node:module";
      import { basename, dirname } from "node:path";
      const [module, packet, suffix] = process.argv.slice(1);
      const link = fs.link;
      let firstBlob = true;
      fs.link = async (from, to) => {
        if (firstBlob && basename(dirname(to)) === "blobs") {
          firstBlob = false;
          const publish = once(process.stdin, "data");
          console.log("staged");
          await publish;
        }
        return link(from, to);
      };
      syncBuiltinESMExports();
      const { archiveSourceRevision } = await import(module);
      const go = once(process.stdin, "data");
      console.log("ready");
      await go;
      const write = (sourceUrl, bytes) => archiveSourceRevision(packet, { sourceUrl, bytes: Buffer.from(bytes) });
      await write("https://example.test/source", "shared");
      await write("https://example.test/" + suffix, suffix);
    `;
    const children = [writer(program, "A"), writer(program, "B")];
    const results = children.map(finished);
    const milestone = (word: string) => Promise.all(children.map((child, index) => Promise.race([
      once(child.stdout, "data").then(([chunk]) => { expect(String(chunk)).toBe(word + "\n"); }),
      results[index]?.then((result) => { throw new Error("Writer exited before barrier: " + result.stderr); }),
    ])));
    try {
      await milestone("ready");
      const staged = milestone("staged");
      for (const child of children) child.stdin.write("go\n");
      await staged;
      for (const child of children) child.stdin.end("publish\n");
      for (const result of await Promise.all(results)) expect(result.code, result.stderr).toBe(0);
    } finally {
      for (const child of children) if (child.exitCode === null) child.kill();
    }
    const files = await readdir(join(sources, "revisions"));
    expect(files).toHaveLength(3);
    const archive = await Promise.all(files.map((name) => readSourceRevision(packet, name.slice(0, -5))));
    expect(archive.map((entry) => entry?.bytes.toString()).sort()).toEqual(["A", "B", "shared"]);
    expect(await readdir(join(sources, "blobs"))).toHaveLength(3);
  });
});
