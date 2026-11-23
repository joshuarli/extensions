import { expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { inspectMedia } from "../src/media.ts";

it("reads dimensions, duration and audio from a synthetic video", async () => {
  const observation = await inspectMedia(fileURLToPath(new URL("./fixtures/synthetic-av.mp4", import.meta.url)), "video");
  expect(observation).toMatchObject({ width: 64, height: 96, duration: 1, audio: true });
  expect(observation.identity).not.toBeNull();
});

it("stops and joins ffmpeg when the account safety gate trips", async () => {
  const { SafetyGate } = await import("../src/safety.ts");
  const gate = new SafetyGate();
  const processing = inspectMedia(fileURLToPath(new URL("./fixtures/synthetic-av.mp4", import.meta.url)), "video", (operation) => gate.guard(operation));
  gate.observe(429, "https://www.instagram.com/", "");
  await expect(processing).rejects.toThrow(/429/);
});
