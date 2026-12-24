import { describe, expect, it } from "vitest";
import { parseArgs, parseSlugList } from "../src/options.ts";

describe("films --slugs-file", () => {
  it("parses a slug file instead of a year crawl", () => {
    const parsed = parseArgs(["films", "--slugs-file", "/tmp/slugs.txt"]);
    expect(parsed.kind).toBe("run");
    if (parsed.kind !== "run") return;
    expect(parsed.options.slugsFile).toBe("/tmp/slugs.txt");
    expect(parsed.options.all).toBe(false);
  });

  it("rejects combining --slugs-file with --all, --year or --month", () => {
    expect(() => parseArgs(["films", "--slugs-file", "/tmp/slugs.txt", "--all"])).toThrow(/--slugs-file cannot be combined/iu);
    expect(() => parseArgs(["films", "--slugs-file", "/tmp/slugs.txt", "--year", "2025"])).toThrow(/--slugs-file cannot be combined/iu);
    expect(() => parseArgs(["films", "--slugs-file", "/tmp/slugs.txt", "--month", "3"])).toThrow(/--slugs-file cannot be combined/iu);
  });

  it("reads slugs ignoring blanks and comments, without duplicates", () => {
    expect(parseSlugList("# missing films\nheathers-the-musical\n\n heel-2025 \nheathers-the-musical\n")).toEqual([
      "heathers-the-musical",
      "heel-2025",
    ]);
  });

  it("rejects an invalid slug in the list", () => {
    expect(() => parseSlugList("heathers-the-musical\n../films/year/2025\n")).toThrow(/Invalid film slug/iu);
  });
});
