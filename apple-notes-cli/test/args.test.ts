import { describe, expect, it } from "vitest";
import { parseArgs, UsageError } from "../src/args.ts";

describe("dl apple-notes arguments", () => {
  it("imports with a server and a token file", () => {
    expect(parseArgs(["--server", "https://notes.example.com", "--token-file=t", "--folder", "Work"])).toEqual({
      kind: "import",
      folder: "Work",
      options: { server: "https://notes.example.com", tokenFile: "t" },
    });
    expect(parseArgs(["--list"])).toEqual({ kind: "list", folder: undefined });
    expect(parseArgs([])).toEqual({ kind: "help" });
  });

  it("refuses an import without a token file and a list with a server", () => {
    expect(() => parseArgs(["--server", "https://notes.example.com"])).toThrow(UsageError);
    expect(() => parseArgs(["--list", "--server", "https://notes.example.com"])).toThrow(UsageError);
  });
});
