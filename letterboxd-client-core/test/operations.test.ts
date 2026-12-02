import { describe, expect, it } from "vitest";
import { filmsByEarliestReleaseIndexUrl } from "../src/operations.ts";

describe("filmsByEarliestReleaseIndexUrl", () => {
  it("ties release-index pages to one uncached scan", () => {
    expect(filmsByEarliestReleaseIndexUrl(2025, 2, "scan one")).toBe(
      "https://letterboxd.com/csi/films/films-browser-list/year/2025/by/release-earliest/page/2/?esiAllowFilters=true&scan=scan%20one",
    );
    expect(filmsByEarliestReleaseIndexUrl(2025, 2, "scan-a")).not.toBe(filmsByEarliestReleaseIndexUrl(2025, 2, "scan-b"));
  });

  it("rejects an empty scan token", () => {
    expect(() => filmsByEarliestReleaseIndexUrl(2025, 1, "")).toThrow(/scan token/iu);
  });
});
