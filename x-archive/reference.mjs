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

const { assembleBookmarkArchive, assembleLikesArchive } = await import(new URL(
  process.env.X_ARCHIVE_REFERENCE_MODULE ? "storage.ts" : "../test/reference-assembly.ts", reference,
).href);
const fixture = JSON.parse(await readFile(new URL("fixtures/assembly.json", import.meta.url), "utf8"));
const archive = assembleBookmarkArchive(fixture.posts, fixture.folders, fixture.state, "42");
archive.export_metadata.exported_at = "2026-01-01T00:00:00.000Z";
assert.deepEqual(archive, fixture.expected);
console.log("1 bookmark assembly reference case passed");

const { mergeBookmark } = await import(new URL(process.env.X_ARCHIVE_REFERENCE_MODULE ? "merge.ts" : "../test/reference-merge.ts", reference).href);
const post = {
  tweet_id: "27", sort_index: "a1", status: "available", folder_ids: ["f"], observed_at: "yesterday",
  first_seen_at: "initial", full_text: "saved", metrics: { likes: 1, replies: 2 },
  media: [{ type: "photo", url: "https://pbs.twimg.com/media/27.jpg" }, {}],
  quoted_tweet: { media: [{ type: "video", variants: [
    { content_type: "video/mp4", url: "https://video.twimg.com/27.mp4" },
  ] }] },
};
const missing = {
  tweet_id: "27", sort_index: "B", status: "unavailable", folder_ids: ["g", "f"], observed_at: "today",
  unavailable_reason: "missing",
};
const refreshed = {
  ...post, metrics: { likes: 0, replies: null }, full_text: "", media: [], quoted_tweet: null,
};
const merged = mergeBookmark(post, missing, "new");
const tweet = {
  tweet_id: "28", sort_index: "b", status: "available", folder_ids: [], observed_at: "now",
  full_text: "stale", raw_tweet: { rest_id: "28", legacy: { full_text: "from raw" } },
};
const posts = [merged, { ...tweet, tweet_id: "29", raw_tweet: undefined, sort_index: null }, tweet, ...fixture.posts];
const likes = assembleLikesArchive(posts, null, "42");
const bookmarks = assembleBookmarkArchive(posts, fixture.folders, fixture.state, "42");
for (const result of [likes, bookmarks]) result.export_metadata.exported_at = "t";
if (process.argv[2]) {
  const { writeFileSync } = await import("node:fs");
  writeFileSync(process.argv[2], JSON.stringify({
    post, missing, merged, refreshed, preserved: mergeBookmark(post, refreshed), tweet, likes, bookmarks,
  }), { flag: "wx" });
}
