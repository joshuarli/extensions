import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildSrt } from "../../youtube-transcript-core/src/srt.ts";

const cases = JSON.parse(readFileSync(new URL("../fixtures/srt.json", import.meta.url), "utf8")) as {
  segments: { start: number; text: string }[];
  expected: string;
}[];
for (const fixture of cases) assert.equal(buildSrt(fixture.segments), fixture.expected);
