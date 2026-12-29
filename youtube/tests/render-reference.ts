import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildMarkdown, metadataFromPlayer } from "../../youtube-transcript-core/src/metadata.ts";
import { extractChapters } from "../../youtube-transcript-core/src/transcript.ts";

const row = JSON.parse(readFileSync(new URL("../fixtures/render.json", import.meta.url), "utf8")) as {
  player: unknown;
  source: string;
  language: string;
  transcript: string;
  markdown: string;
  chapters: unknown;
  expectedChapters: unknown;
};
assert.equal(buildMarkdown(metadataFromPlayer(row.player, row.source, row.language), row.transcript), row.markdown);
assert.deepEqual(extractChapters(row.chapters), row.expectedChapters);
