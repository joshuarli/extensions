import { describe, expect, it } from "vitest";
import { filmUrlForSlug, filmsByEarliestReleaseIndexUrl, isFilmSlug } from "../src/operations.ts";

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

describe("film slugs", () => {
  it("accepts ordinary Letterboxd slugs and builds film URLs", () => {
    expect(isFilmSlug("heathers-the-musical")).toBe(true);
    expect(isFilmSlug("heel-2025")).toBe(true);
    expect(isFilmSlug("the-good-boy-2025")).toBe(true);
    expect(filmUrlForSlug("Heathers-The-Musical")).toBe("https://letterboxd.com/film/heathers-the-musical/");
  });

  it("rejects slugs that could escape the film path", () => {
    for (const slug of ["", "../films/year/2025", "a/b", "a b", "-leading", "trailing-", "a..b", "a?x=1"]) {
      expect(isFilmSlug(slug), slug).toBe(false);
      expect(() => filmUrlForSlug(slug), slug).toThrow(/slug/iu);
    }
  });
});
