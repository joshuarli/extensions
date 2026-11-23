import { expect, it } from "vitest";
import { help, parseArgs } from "../src/args.ts";

it("parses the documented spike invocation and help offline", () => {
  expect(parseArgs(["spike", "--cdp-url", "http://127.0.0.1:9222", "--sample", "/sample.tsv", "--out", "/output"])).toEqual({ kind: "spike", cdpUrl: "http://127.0.0.1:9222", sample: "/sample.tsv", out: "/output" });
  expect(parseArgs(["spike", "--help"])).toEqual({ kind: "help" });
  expect(help).toContain("--sample PATH");
  expect(() => parseArgs(["spike", "--cdp-url", "http://example.test"])).toThrow();
});
