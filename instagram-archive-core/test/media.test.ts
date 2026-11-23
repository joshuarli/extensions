import { expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { inspectMedia } from "../src/media.ts";

it("reads dimensions, duration and audio from a synthetic video", () => {
  const observation = inspectMedia(fileURLToPath(new URL("./fixtures/synthetic-av.mp4", import.meta.url)), "video");
  expect(observation).toMatchObject({ width: 64, height: 96, duration: 1, audio: true });
  expect(observation.identity).not.toBeNull();
});
