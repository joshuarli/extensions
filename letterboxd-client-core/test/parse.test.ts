import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { assertCompleteReleaseIndexPage, parseFilmPage, parseFullReviewText, parseReleaseIndexPage } from "../src/parse.ts";

const FIXTURES = fileURLToPath(new URL("fixtures/", import.meta.url));
const CAPTURED_AT = "2026-01-01T00:00:00.000Z";

function fixture(name: string): string {
  return readFileSync(FIXTURES + name, "utf8");
}

function film(slug: string) {
  return parseFilmPage({
    html: fixture(slug + ".html"),
    jsonText: fixture(slug + ".json"),
    statsHtml: fixture(slug + ".stats.html"),
    histogramHtml: fixture(slug + ".histogram.html"),
    capturedAt: CAPTURED_AT,
  });
}

describe("parseFilmPage", () => {
  it("extracts film identity, details, people, artwork, statistics, and popular reviews", () => {
    const { film: companion, truncatedReviews } = film("companion-2025");
    expect(companion.url).toBe("https://letterboxd.com/film/companion-2025/");
    expect(companion.capturedAt).toBe(CAPTURED_AT);
    expect(companion.ids).toEqual({
      letterboxd: 977172,
      letterboxdLid: "F04o",
      slug: "companion-2025",
      imdb: "tt26584495",
      tmdb: 1084199,
      tmdbType: "movie",
    });
    expect(companion.title).toBe("Companion");
    expect(companion.tagline).toBe("Find someone made just for you.");
    expect(companion.runtimeMinutes).toBe(97);
    expect(companion.studios.map((studio) => studio.name)).toContain("BoulderLight Pictures");
    expect(companion.countries).toEqual([{ name: "USA", url: "https://letterboxd.com/films/country/usa/" }]);
    expect(companion.primaryLanguage?.name).toBe("English");
    expect(companion.spokenLanguages.map((language) => language.name)).toEqual(["Russian", "German", "Chinese", "English", "Spanish"]);
    expect(companion.alternativeTitles[0]).toBe("Compañera Perfecta");
    expect(companion.genres).toEqual(["Thriller", "Science Fiction", "Horror"]);
    expect(companion.themes.map((theme) => theme.name)).toContain("Twisted dark psychological thriller");
    expect(companion.directors).toEqual([{ name: "Drew Hancock", url: "https://letterboxd.com/director/drew-hancock/" }]);
    expect(companion.cast[0]).toEqual({
      name: "Sophie Thatcher",
      url: "https://letterboxd.com/actor/sophie-thatcher/",
      character: "Iris",
    });
    expect(companion.crew.find((credit) => credit.role === "Producers")?.people.map((person) => person.name)).toContain("Zach Cregger");
    expect(companion.artwork.posterUrl).toContain("977172-companion-2025");
    expect(companion.artwork.backdrop2xUrl).toContain("1920-1920-1080-1080");
    expect(companion.ratings).toMatchObject({
      value: 3.38,
      count: 1753589,
      reviewCount: 617391,
      fansDisplay: "5.4K fans",
    });
    expect(companion.ratings?.distribution).toHaveLength(10);
    expect(companion.statistics).toEqual({ watched: 2004709, listed: 283959, liked: 551721 });
    expect(companion.popularReviews).toHaveLength(12);
    expect(companion.popularReviews[0]).toMatchObject({
      rank: 1,
      viewingId: "786077108",
      rating: 4.5,
      likeCount: 67865,
      commentCount: 101,
      language: "en",
      containsSpoilers: false,
    });
    expect(companion.popularReviews[0]?.author).toMatchObject({ username: "nolanscheetz", displayName: "nolan" });
    expect(companion.popularReviews[11]?.containsSpoilers).toBe(true);
    expect(truncatedReviews).toEqual([]);
  });


  it("treats empty histogram buckets as zero ratings", () => {
    const parsed = parseFilmPage({
      html: fixture("companion-2025.html"),
      jsonText: fixture("companion-2025.json"),
      statsHtml: fixture("companion-2025.stats.html"),
      histogramHtml: fixture("melissa-villasenor-welpwhat-now.histogram.html"),
      capturedAt: CAPTURED_AT,
    });
    expect(parsed.film.ratings?.distribution).toEqual([1, 0, 7, 13, 23, 62, 41, 36, 8, 11]);
  });

  it("uses the earliest release across grouped release tables rather than the first displayed row", () => {
    const { film: companion } = film("companion-2025");
    expect(companion.releases[0]).toMatchObject({
      date: "2025-01-25",
      type: "Premiere",
      countries: [{ name: "Germany", note: "Fantasy Filmfest White Nights" }],
    });
    expect(companion.releases.some((release) => release.date === "2025-01-22" && release.type === "Theatrical limited")).toBe(true);
    expect(companion.releaseDate).toBe("2025-01-22");
  });

  it("extracts TMDB television identifiers from the external link", () => {
    const { film: missingYou } = film("missing-you-2025");
    expect(missingYou.ids.tmdb).toBe(244243);
    expect(missingYou.ids.tmdbType).toBe("tv");
    expect(missingYou.ids.imdb).toBe("tt31019484");
    expect(missingYou.releaseDate).toBe("2025-01-01");
  });

  it("extracts original titles and identifies truncated popular reviews", () => {
    const { film: neZha, truncatedReviews } = film("ne-zha-2");
    expect(neZha.originalTitle).toBe("哪吒之魔童闹海");
    expect(neZha.primaryLanguage?.name).toBe("Chinese");
    expect(neZha.releaseDate).toBe("2025-01-29");
    expect(truncatedReviews).toEqual([{ viewingId: "810476685", fullTextUrl: "/s/full-text/viewing:810476685/" }]);
  });
});

describe("parseFullReviewText", () => {
  it("extracts complete review prose from the full-text fragment", () => {
    const full = parseFullReviewText(fixture("ne-zha-2-review-810476685-full.html"));
    expect(full.bodyText.length).toBeGreaterThan(1000);
    expect(full.bodyText).toContain("a pedestal as well");
    expect(full.bodyText).toContain("{2025 Movies Ranked}");
    expect(full.bodyHtml).toContain("<p>This will easily go down");
  });
});

describe("parseReleaseIndexPage", () => {

  it("rejects a truncated nonfinal page", () => {
    expect(() => assertCompleteReleaseIndexPage({ entries: [{ href: "https://letterboxd.com/film/example/", position: 1 }], hasNext: true }, 7)).toThrow(/instead of 72/u);
  });

  it("extracts all seventy-two entries and the presence of a next page from the CSI fragment", () => {
    const page = parseReleaseIndexPage(fixture("release-index-2025-page-1.html"));
    expect(page.entries).toHaveLength(72);
    expect(page.hasNext).toBe(true);
    expect(page.entries[0]).toEqual({
      href: "https://letterboxd.com/film/dont-die-the-man-who-wants-to-live-forever/",
      position: 1,
    });
    expect(page.entries[71]?.href).toBe("https://letterboxd.com/film/la-latina/");
  });
});
