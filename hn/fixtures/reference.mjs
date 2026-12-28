import { readFile } from "node:fs/promises";
import { collectThread } from "../../hackernews-archive-core/src/thread.ts";

const items = JSON.parse(await readFile(new URL("thread.json", import.meta.url), "utf8"));
const result = await collectThread(5, async (id) => {
  const item = items.find((entry) => entry.id === id);
  if (!item) throw new Error(`missing ${id}`);
  const { kind, parent, poll, ...rest } = item;
  return { ...rest, type: kind, ...(parent === null ? {} : { parent }), ...(poll === null ? {} : { poll }) };
}, "2026-01-01T00:00:00.000Z");
process.stdout.write(JSON.stringify({ root: result.rootId, ids: result.items.map((item) => item.id) }));
