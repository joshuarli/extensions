import { expect, it } from "vitest";
import { parseOracleDone } from "../src/oracle.ts";

const marker = "Instagram reference archive\nuv run ig --backend cdp --cdp-url http://example.test scan @alice  # exit 0\nuv run ig --backend cdp --cdp-url http://example.test scan --saved  # exit 0\n";

it("validates oracle scan subjects without accepting unsafe profile paths", () => {
  expect(parseOracleDone(marker)).toMatchObject({ profiles: ["alice"], database: "instagram.db" });
  expect(() => parseOracleDone("uv run ig scan @../escape\nuv run ig scan --saved")).toThrow();
});

it("reads synthetic oracle membership and measures its saved video", async () => {
  const { fileURLToPath } = await import("node:url");
  const { readOracle } = await import("../src/oracle.ts");
  const root = fileURLToPath(new URL("./fixtures/", import.meta.url));
  const done = parseOracleDone(marker);
  const archive = await readOracle(root, done, ["synthetic-av"]);
  expect(archive.profile).toEqual(["synthetic-av"]);
  expect(archive.saved).toEqual(["synthetic-av"]);
  expect(archive.posts["synthetic-av"]?.media).toMatchObject([{ kind: "video", identity: "synthetic-av.mp4", width: 64, height: 96, audio: true, duration: 1 }]);
});

it("keeps a missing oracle media file as an unverified item", async () => {
  const { fileURLToPath } = await import("node:url");
  const { readOracle } = await import("../src/oracle.ts");
  const root = fileURLToPath(new URL("./fixtures/", import.meta.url));
  const done = parseOracleDone(marker);
  const archive = await readOracle(root, done, ["missing"]);
  expect(archive.posts["missing"]?.media).toEqual([null]);
});
