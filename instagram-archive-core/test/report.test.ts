import { expect, it } from "vitest";
import { compareArchives, type Archive } from "../src/report.ts";

const media = (identity: string, width: number) => ({ kind: "image" as const, identity, width, height: 100, duration: null, audio: false });
const fixture = (): Archive => ({ profile: ["a"], saved: ["a"], pages: 2, posts: { a: { shortid: "a", media: [media("one", 100), media("two", 200)] } } });

it("reports membership, order, dimensions, media count and unobserved posts", () => {
  const oracle = fixture();
  const actual = fixture();
  actual.saved = [];
  actual.posts["a"]!.media = [media("two", 200), media("one", 100), media("three", 300)];
  const report = compareArchives(["a", "missing"], oracle, actual);
  expect(report.verdict).toBe("fail");
  for (const field of ["saved membership", "carousel order", "media count", "image dimensions", "post identity"]) expect(report.rows.some((row) => row.field === field && row.result !== "same")).toBe(true);
});

it("compares video dimensions, audio presence and duration", () => {
  const oracle: Archive = { ...fixture(), posts: { a: { shortid: "a", media: [{ kind: "video", identity: "frame", width: 1080, height: 1920, audio: true, duration: 5 }] } } };
  const actual: Archive = { ...fixture(), posts: { a: { shortid: "a", media: [{ kind: "video", identity: "frame", width: 720, height: 1280, audio: false, duration: 4 }] } } };
  const report = compareArchives(["a"], oracle, actual);
  for (const field of ["video dimensions", "audio presence", "duration"]) expect(report.rows.some((row) => row.field === field && row.result === "different")).toBe(true);
});

it("marks an unmatched media identity unverified rather than claiming a reorder", () => {
  const reference = fixture();
  const actual = fixture();
  actual.posts["a"]!.media[0]!.identity = "unknown-variant";
  expect(compareArchives(["a"], reference, actual).rows.find((row) => row.field === "carousel order")?.result).toBe("unverified");
});

it("reports all media fields as unverified when a reference file is missing", () => {
  const reference = fixture();
  const actual = fixture();
  reference.posts["a"]!.media = [null];
  actual.posts["a"]!.media = [media("one", 100)];
  const rows = compareArchives(["a"], reference, actual).rows.filter((row) => row.subject === "a #1");
  for (const field of ["image dimensions", "video dimensions", "audio presence", "duration"]) expect(rows.find((row) => row.field === field)?.result).toBe("unverified");
});

it("compares each profile scope and the recorded post username", () => {
  const reference = fixture();
  const actual = fixture();
  reference.profiles = { alice: { ids: ["a"], pages: 0, complete: true }, bob: { ids: [], pages: 0, complete: true } };
  actual.profiles = { alice: { ids: [], pages: 1, complete: true }, bob: { ids: ["a"], pages: 2, complete: true } };
  reference.posts["a"]!.username = "unknown";
  actual.posts["a"]!.username = "alice";
  const rows = compareArchives(["a"], reference, actual).rows;
  expect(rows.find((row) => row.subject === "profile alice" && row.field === "missing")?.result).toBe("different");
  expect(rows.find((row) => row.subject === "a" && row.field === "username")?.result).toBe("different");
});
