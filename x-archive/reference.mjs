import { strict as assert } from "node:assert";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const reference = process.env.X_ARCHIVE_REFERENCE_MODULE
  ? pathToFileURL(process.env.X_ARCHIVE_REFERENCE_MODULE).href
  : new URL("../x-archive-core/src/raw.ts", import.meta.url).href;
const { decodeBookmark } = await import(reference);
const cases = JSON.parse(await readFile(new URL("fixtures/bookmarks.json", import.meta.url), "utf8"));
for (const item of cases) {
  let valid = true;
  try {
    decodeBookmark(JSON.parse(item.json));
  } catch {
    valid = false;
  }
  assert.equal(valid, item.valid, item.json);
}
console.log(`${cases.length} reference cases passed`);

const { assembleBookmarkArchive } = await import(new URL("storage.ts", reference).href);
const fixture = JSON.parse(await readFile(new URL("fixtures/assembly.json", import.meta.url), "utf8"));
const archive = assembleBookmarkArchive(fixture.posts, fixture.folders, fixture.state, "42");
archive.export_metadata.exported_at = "2026-01-01T00:00:00.000Z";
assert.deepEqual(archive, fixture.expected);
console.log("1 bookmark assembly reference case passed");
