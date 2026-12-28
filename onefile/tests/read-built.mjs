import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { explodeArchive } from "../../onefile-core/src/explode.ts";
import { ONEFILE_LOADER_SOURCE } from "../../lib/generated/assets.ts";

const fixture = JSON.parse(await readFile(new URL("archive.json", import.meta.url), "utf8"));
assert.equal(await readFile(new URL("../loader.js", import.meta.url), "utf8"), ONEFILE_LOADER_SOURCE);
for (const path of process.argv.slice(2)) {
  const archive = await explodeArchive(Uint8Array.from(await readFile(path)));
  assert.equal(new TextDecoder().decode(archive.html), fixture.html);
  assert.deepEqual(archive.metadata, { sourceUrl: fixture.sourceUrl, capturedAtMs: fixture.capturedAtMs, unresolved: fixture.unresolved });
  assert.deepEqual(archive.files.map((file) => ({ name: file.name, mime: file.mime, data: Buffer.from(file.data).toString("base64") })), fixture.files);
}
