import { describe, expect, it } from "vitest";
import { compactRecords } from "../src/compact.ts";
import { createFakeArchive, createMemoryFs, lineFor } from "./fakes.ts";

describe("compactRecords", () => {
  it("keeps only the newest line per conversation id", async () => {
    const fs = createMemoryFs({
      "/archive/records.jsonl": [
        lineFor("a", "Old A", 1, 10),
        lineFor("b", "B", 2, 20),
        lineFor("a", "New A", 1, 30),
        lineFor("c", "C", 3, 30),
        lineFor("b", "B refreshed", 2, 40),
      ].join("\n") + "\n",
    });
    const result = await compactRecords(fs, "/archive/records.jsonl", createFakeArchive());
    expect(result).toMatchObject({ kept: 3, dropped: 2 });
    const lines = fs.files.get("/archive/records.jsonl")!.split("\n").filter(Boolean);
    expect(lines).toHaveLength(3);
    expect(JSON.parse(lines[0]!).title).toBe("New A");
    expect(JSON.parse(lines[1]!).title).toBe("B refreshed");
    expect(JSON.parse(lines[2]!).title).toBe("C");
  });

  it("drops malformed lines and preserves valid records verbatim", async () => {
    const good = lineFor("a", "A", 1, 10);
    const fs = createMemoryFs({ "/archive/records.jsonl": `not json\n${good}\n` });
    const result = await compactRecords(fs, "/archive/records.jsonl", createFakeArchive());
    expect(result).toMatchObject({ kept: 1, dropped: 1 });
    expect(fs.files.get("/archive/records.jsonl")).toBe(good + "\n");
  });

  it("is a no-op for an already-compact file", async () => {
    const fs = createMemoryFs({
      "/archive/records.jsonl": [lineFor("a", "A"), lineFor("b", "B")].join("\n") + "\n",
    });
    const before = fs.files.get("/archive/records.jsonl");
    const result = await compactRecords(fs, "/archive/records.jsonl", createFakeArchive());
    expect(result).toMatchObject({ kept: 2, dropped: 0 });
    expect(fs.files.get("/archive/records.jsonl")).toBe(before);
  });

  it("handles a missing records file as empty", async () => {
    const fs = createMemoryFs();
    const result = await compactRecords(fs, "/archive/records.jsonl", createFakeArchive());
    expect(result).toMatchObject({ kept: 0, dropped: 0 });
  });
});
