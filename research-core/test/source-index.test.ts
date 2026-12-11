import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { createPacket, PACKET_LAYOUT } from "../src/packet.ts";
import { archiveSourceRevision, readSourcePassage, type PassageRange } from "../src/store/source-revisions.ts";

it("rebuilds a disposable FTS5 index from the same verified source passage bytes", async () => {
  await mkdir(".work", { recursive: true });
  const scratch = await realpath(await mkdtemp(".work/research-source-index-"));
  const packet = join(scratch, "packet");
  const index = join(packet, "index.sqlite");
  try {
    await createPacket(packet, "What did the archives say about bzip?");
    const manifest = await readFile(join(packet, PACKET_LAYOUT.manifest));
    const input = [
      ["archive", "The bzip archive uses a block transform."],
      ["decoder", "A different bzip decoder reads the headers."],
      ["other", "This source covers an unrelated tool."],
    ] as const;
    const ranges: PassageRange[] = [];
    for (const [slug, text] of input) {
      const source = await archiveSourceRevision(packet, {
        sourceUrl: "https://example.test/" + slug,
        bytes: Buffer.from(text),
      });
      ranges.push({ revisionId: source.revisionId, startByte: 0, endByte: source.byteLength });
    }

    const canonical = async () => Promise.all(ranges.map(async (range) => {
      const passage = await readSourcePassage(packet, range);
      if (passage === null) throw new Error("Missing canonical source passage");
      return { passage_id: passage.passageId, ...passage.range, exact_text: passage.text };
    }));
    const rebuild = async () => {
      const passages = await canonical();
      const database = new DatabaseSync(index);
      try {
        database.exec(`CREATE VIRTUAL TABLE passages USING fts5(
          passage_id UNINDEXED, revisionId UNINDEXED, startByte UNINDEXED, endByte UNINDEXED, exact_text
        )`);
        const insert = database.prepare("INSERT INTO passages VALUES (?, ?, ?, ?, ?)");
        for (const passage of passages) {
          insert.run(passage.passage_id, passage.revisionId, passage.startByte, passage.endByte, passage.exact_text);
        }
      } finally {
        database.close();
      }
    };
    const search = () => {
      const database = new DatabaseSync(index, { readOnly: true });
      try {
        return database.prepare("SELECT * FROM passages WHERE exact_text MATCH ? ORDER BY passage_id").all("bzip");
      } finally {
        database.close();
      }
    };

    const passages = await canonical();
    const expected = passages.slice(0, 2).sort((a, b) => a.passage_id.localeCompare(b.passage_id));
    await rebuild();
    const first = search();
    expect(first).toEqual(expected);
    await rm(index);
    expect(await canonical()).toEqual(passages);
    await rebuild();
    expect(search()).toEqual(first);
    expect(await readFile(join(packet, PACKET_LAYOUT.manifest))).toEqual(manifest);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
