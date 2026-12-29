import { describe, expect, it } from "vitest";
import { help, parseArgs, UsageError } from "../reference/args.ts";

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

  it("accepts the commands its help shows", () => {
    const shown = [...help.matchAll(/^ {2}dl apple-notes (.+)$/gmu)].map(([, line = ""]) => line.replaceAll(/[[\]]/gu, "").split(" "));
    expect(shown.map((argv) => parseArgs(argv).kind)).toEqual(["list", "import"]);
  });

  it("refuses an import without a token file and a list with a server", () => {
    expect(() => parseArgs(["--server", "https://notes.example.com"])).toThrow(UsageError);
    expect(() => parseArgs(["--list", "--server", "https://notes.example.com"])).toThrow(UsageError);
  });
});
