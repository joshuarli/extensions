import { expect, it } from "vitest";
import { parseOracleDone } from "../src/oracle.ts";

it("validates oracle scan subjects without accepting unsafe profile paths", () => {
  expect(parseOracleDone('{"profile":"alice","saved":"alice","database":"instagram.db","media_dir":"images"}')).toMatchObject({ profile: "alice", saved: "alice" });
  expect(() => parseOracleDone('{"profile":"../escape","saved":"alice","database":"instagram.db","media_dir":"images"}')).toThrow();
});
