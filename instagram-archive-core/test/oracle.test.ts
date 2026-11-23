import { expect, it } from "vitest";
import { parseOracleDone } from "../src/oracle.ts";

it("validates oracle scan subjects without accepting unsafe profile paths", () => {
  expect(parseOracleDone('{"profile":"alice","saved":"alice","database":"instagram.db","media_dir":"images"}')).toMatchObject({ profile: "alice", saved: "alice" });
  expect(() => parseOracleDone('{"profile":"../escape","saved":"alice","database":"instagram.db","media_dir":"images"}')).toThrow();
});

it("reads synthetic oracle membership and measures its saved video", async () => {
  const { fileURLToPath } = await import("node:url");
  const { readOracle } = await import("../src/oracle.ts");
  const root = fileURLToPath(new URL("./fixtures/", import.meta.url));
  const done = parseOracleDone('{"profile":"alice","saved":"alice","database":"synthetic-oracle.db","media_dir":"."}');
  const archive = await readOracle(root, done, ["synthetic-av"]);
  expect(archive.profile).toEqual(["synthetic-av"]);
  expect(archive.saved).toEqual(["synthetic-av"]);
  expect(archive.posts["synthetic-av"]?.media).toMatchObject([{ kind: "video", identity: "synthetic-av.mp4", width: 64, height: 96, audio: true, duration: 1 }]);
});

it("keeps a missing oracle media file as an unverified item", async () => {
  const { fileURLToPath } = await import("node:url");
  const { readOracle } = await import("../src/oracle.ts");
  const root = fileURLToPath(new URL("./fixtures/", import.meta.url));
  const done = parseOracleDone('{"profile":"alice","saved":"alice","database":"synthetic-oracle.db","media_dir":"."}');
  const archive = await readOracle(root, done, ["missing"]);
  expect(archive.posts["missing"]?.media).toEqual([null]);
});
