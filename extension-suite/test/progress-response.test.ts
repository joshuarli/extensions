import { Schema } from "effect";
import { expect, test } from "vitest";
import { decodeSuiteResponse, SuiteResponseSchema } from "../src/message-contract.ts";
import { readXThreadProgress, startXThreadProgress } from "../../extension-x-thread-archive/src/progress.ts";

test("undefined suite responses surface as a clear message", () => {
  expect(() => decodeSuiteResponse(undefined)).toThrow(/did not answer/iu);
});

test("progress responses decode as suite messages", () => {
  startXThreadProgress(1, "42", "X thread: starting…");
  const wire = { progress: readXThreadProgress(1) };
  expect(Schema.decodeUnknownSync(SuiteResponseSchema)(wire)).toEqual(wire);
  expect(Schema.decodeUnknownSync(SuiteResponseSchema)({
    progress: { active: true, title: "x", error: undefined, filename: undefined },
  })).toEqual({
    progress: { active: true, title: "x" },
  });
});