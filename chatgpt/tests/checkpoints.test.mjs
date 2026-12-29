import { readFileSync } from "node:fs";
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { decodeArchiveState, encodeArchiveState } from "../../chatgpt-archive-core/src/state.ts";

const cases = JSON.parse(readFileSync(new URL("../fixtures/checkpoints.json", import.meta.url), "utf8"));

describe("checkpoint fixtures", () => {
  for (const [index, fixture] of cases.entries()) {
    it(`matches checkpoint ${index}`, () => {
      assert.equal(decodeArchiveState(fixture.text) !== null, fixture.valid);
    });
  }
  it("encodes the persisted checkpoint", () => {
    const expected = readFileSync(new URL("../fixtures/checkpoint-state.json", import.meta.url), "utf8");
    assert.equal(encodeArchiveState(decodeArchiveState(expected)), expected);
  });
});
