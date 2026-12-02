import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeTempDir } from "../../lib/test/tmp.ts";
import type { FilmMetadata } from "../../letterboxd-archive-core/src/model.ts";
import { archivePath, readArchiveFile, writeArchiveFile } from "../src/archive-file.ts";

const FILM: FilmMetadata = {
  url: "https://letterboxd.com/film/example/",
  capturedAt: "2026-01-01T00:00:00.000Z",
  ids: { letterboxd: 1, letterboxdLid: "ab", slug: "example", imdb: null, tmdb: null, tmdbType: null },
  title: "Example",
  originalTitle: null,
  year: 2025,
  tagline: null,
  synopsis: null,
  runtimeMinutes: null,
  releaseDate: "2025-01-01",
  genres: [],
  themes: [],
  studios: [],
  countries: [],
  primaryLanguage: null,
  spokenLanguages: [],
  alternativeTitles: [],
  directors: [],
  cast: [],
  crew: [],
  releases: [],
  artwork: { posterUrl: null, backdropUrl: null, backdrop2xUrl: null },
  ratings: null,
  statistics: null,
  popularReviews: [],
};

describe("archive files", () => {
  it("starts schema version two archives empty when a schema version one archive exists", () => {
    const root = makeTempDir("letterboxd-archive-v1-");
    const path = archivePath(root, 2025, 1);
    writeFileSync(path, JSON.stringify({
      schemaVersion: 1,
      year: 2025,
      month: 1,
      films: [{ url: "https://letterboxd.com/film/old/", title: "Old", year: 2025, releaseDate: "2025-01-01", synopsis: null, genres: [], directors: [], cast: [], posterUrl: null, backdropUrl: null }],
      updatedAt: "2025-01-01T00:00:00.000Z",
    }));
    const archive = readArchiveFile(path, 2025, 1);
    expect(archive.schemaVersion).toBe(2);
    expect(archive.films).toEqual([]);
  });

  it("round-trips schema version two film records atomically", () => {
    const root = makeTempDir("letterboxd-archive-v2-");
    const path = archivePath(root, 2025, 1);
    writeArchiveFile(path, { schemaVersion: 2, year: 2025, month: 1, films: [FILM], updatedAt: "2026-01-01T00:00:00.000Z" });
    expect(readArchiveFile(path, 2025, 1).films).toEqual([FILM]);
    expect(JSON.parse(readFileSync(path, "utf8")).schemaVersion).toBe(2);
  });

  it("rejects an archive whose range does not match its file name", () => {
    const root = makeTempDir("letterboxd-archive-range-");
    const path = archivePath(root, 2025, 1);
    writeFileSync(path, JSON.stringify({ schemaVersion: 2, year: 2025, month: 2, films: [], updatedAt: "2026-01-01T00:00:00.000Z" }));
    expect(() => readArchiveFile(path, 2025, 1)).toThrow(/range does not match/u);
    expect(existsSync(join(root, "films-2025-01.json"))).toBe(true);
  });
});
