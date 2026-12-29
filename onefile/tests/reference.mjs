import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseCliArgs } from "../../lib/cli.ts";
import { explodeArchive } from "../../onefile-core/src/explode.ts";
import { buildStoredZip } from "../../onefile-core/src/zip.ts";

const cases = JSON.parse(await readFile(new URL("arguments.json", import.meta.url), "utf8"));
for (const row of cases) {
  if (row.error) {
    assert.throws(() => parseCliArgs(row.argv, { values: ["out"], flags: ["portable"], maxPositionals: 1 }), { message: row.error });
  } else {
    const result = parseCliArgs(row.argv, { values: ["out"], flags: ["portable"], maxPositionals: 1 });
    assert.deepEqual(Object.fromEntries(result.values), row.values);
    assert.deepEqual([...result.flags], row.flags);
    assert.deepEqual(result.positional, row.positional);
  }
}

const fixture = JSON.parse(await readFile(new URL("archive.json", import.meta.url), "utf8"));
for (const encoded of [fixture.appended, fixture.inline]) {
  const result = await explodeArchive(Uint8Array.from(Buffer.from(encoded, "base64")));
  assert.equal(new TextDecoder().decode(result.html), fixture.html);
  assert.deepEqual(result.metadata, {
    sourceUrl: fixture.sourceUrl,
    capturedAtMs: fixture.capturedAtMs,
    unresolved: fixture.unresolved,
  });
  assert.deepEqual(result.files.map((file) => ({
    name: file.name,
    mime: file.mime,
    data: Buffer.from(file.data).toString("base64"),
  })), fixture.files);
}

process.env.TZ = "UTC";
const zipFixture = JSON.parse(await readFile(new URL("zip.json", import.meta.url), "utf8"));
const bytes = await buildStoredZip({
  files: [
    { name: "é/hi.txt", data: Uint8Array.from([0, 1, 2, 255]), modifiedMs: 1700000000000 },
    { name: "empty", data: new Uint8Array(), modifiedMs: 1700000000000 },
  ],
  archiveStartOffset: 5,
});
assert.equal(Buffer.from(bytes).toString("base64"), zipFixture.zip);
