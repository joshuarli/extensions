import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseCaptionSegments } from "../../youtube-transcript-core/src/transcript.ts";

const cases = JSON.parse(readFileSync(new URL("../fixtures/captions.json", import.meta.url), "utf8")) as {
  xml: string;
  expected: { start: number; text: string }[];
}[];
for (const fixture of cases) assert.deepEqual(parseCaptionSegments(fixture.xml), fixture.expected);
