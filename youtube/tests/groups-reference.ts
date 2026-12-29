import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { groupTranscriptSegments, parseCaptionSegments } from "../../youtube-transcript-core/src/transcript.ts";

const cases = JSON.parse(readFileSync(new URL("../fixtures/groups.json", import.meta.url), "utf8")) as {
  segments: { start: number; text: string }[];
  expected: unknown;
}[];
for (const fixture of cases) assert.deepEqual(groupTranscriptSegments(fixture.segments), fixture.expected);
const captured = readFileSync(new URL("../../extension-youtube-transcript/test/fixtures/UH6HCSNs7Os-caption.xml", import.meta.url), "utf8");
const expected = JSON.parse(readFileSync(new URL("../fixtures/captured-groups.json", import.meta.url), "utf8")) as unknown;
assert.deepEqual(groupTranscriptSegments(parseCaptionSegments(captured)), expected);
