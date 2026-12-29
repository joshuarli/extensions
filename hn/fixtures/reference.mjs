import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { inflateRawSync } from "node:zlib";
import { decodeItem } from "../../hackernews-archive-core/src/client.ts";
import { renderThread } from "../../hackernews-archive-core/src/render.ts";
import { collectThread } from "../../hackernews-archive-core/src/thread.ts";

const items = JSON.parse(await readFile(new URL("thread.json", import.meta.url), "utf8"));
const result = await collectThread(5, async (id) =>
  decodeItem(items.find((entry) => entry.id === id), id), "2026-01-01T00:00:00.000Z");
const page = await readFile(process.argv[2], "utf8");
const payload = /data-encoding="deflate-base64">([A-Za-z0-9+/=]+)<\/script>/u;
const encoded = page.match(payload)[1];
assert.deepEqual(JSON.parse(inflateRawSync(Buffer.from(encoded, "base64"))), result);
assert.equal(page.replace(payload, ""), (await renderThread(result)).replace(payload, ""));
assert.deepEqual(JSON.parse(await readFile(process.argv[3], "utf8")), result);
process.stdout.write(JSON.stringify({ root: result.rootId, ids: result.items.map((item) => item.id) }));
