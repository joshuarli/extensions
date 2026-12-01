import { describe, expect, it } from "vitest";
import { parseQueryFile } from "../src/cli.ts";

describe("query file", () => {
  it("keeps hashtag queries and drops comment lines", () => {
    const queries = parseQueryFile("#antiquemarket\n  #大江戸骨董市  \n\noedo antique market\n# a note\n");
    expect(queries).toEqual(["#antiquemarket", "#大江戸骨董市", "oedo antique market"]);
  });
});
