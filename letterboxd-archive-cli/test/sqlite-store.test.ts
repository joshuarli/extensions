import { DatabaseSync } from "node:sqlite";
import { encodeArtworkUrl, expandArtworkUrl, unpackReviewBodies } from "../src/sqlite-store.ts";
import { describe, expect, it } from "vitest";
import { makeTempDir } from "../../lib/test/tmp.ts";
import type { FilmMetadata } from "../../letterboxd-archive-core/src/model.ts";
import { archiveDatabasePath, openArchiveStore } from "../src/sqlite-store.ts";

const FILM: FilmMetadata = {
  capturedAt: "2026-01-01T00:00:00.000Z",
  ids: { letterboxd: 101, slug: "example-2025", imdb: "tt0000101", tmdb: 55, tmdbType: "movie" },
  title: "Example",
  originalTitle: "Exemple",
  year: 2025,
  tagline: "A tagline",
  synopsis: "A synopsis",
  runtimeMinutes: 95,
  releaseDate: "2025-01-15",
  genres: ["Drama", "Thriller"],
  themes: ["Theme one"],
  studios: ["Studio one"],
  countries: ["USA", "France"],
  primaryLanguage: "English",
  spokenLanguages: ["French", "English"],
  alternativeTitles: ["Alt one", "Alt two"],
  cast: [
    { name: "Actor One", url: "https://letterboxd.com/actor/actor-one/", character: "Character one" },
    { name: "Actor Two", url: "https://letterboxd.com/actor/actor-two/", character: null },
  ],
  crew: [
    { role: "Director", people: [{ name: "Director One", url: "https://letterboxd.com/director/director-one/" }] },
    { role: "Writer", people: [
      { name: "Writer One", url: "https://letterboxd.com/writer/writer-one/" },
      { name: "Writer Two", url: "https://letterboxd.com/writer/writer-two/" },
    ] },
  ],
  releases: [
    { date: "2025-01-10", type: "Premiere", countries: [{ name: "France", certification: null, note: "Festival" }] },
    { date: "2025-01-15", type: "Theatrical", countries: [
      { name: "USA", certification: "R", note: null },
      { name: "Canada", certification: "18A", note: null },
    ] },
  ],
  artwork: { posterUrl: "https://a.ltrbxd.com/poster.jpg", backdropUrl: "https://a.ltrbxd.com/backdrop.jpg" },
  ratings: { value: 3.5, count: 1000, reviewCount: 200, distribution: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
  statistics: { watched: 5000, listed: 600, liked: 700 },
  popularReviews: [
    {
      rank: 1,
      viewingId: "123456",
      authorUsername: "reviewer",
      authorDisplayName: "A Reviewer",
      rating: 4.5,
      bodyHtml: "<p>Loved it</p>",
      language: "en",
      containsSpoilers: false,
      likeCount: 100,
      commentCount: 5,
    },
  ],
};

function rows(database: DatabaseSync, sql: string, ...parameters: (number | string)[]): unknown[] {
  return database.prepare(sql).all(...parameters);
}

describe("sqlite archive store", () => {
  it("round-trips a film through normalized relations", () => {
    const root = makeTempDir("letterboxd-sqlite-");
    const path = archiveDatabasePath(root);
    const store = openArchiveStore(path);
    store.saveFilms([FILM]);
    expect(store.filmCount()).toBe(1);
    expect(store.knownReleaseDate("example-2025")).toBe("2025-01-15");
    expect(store.knownReleaseDate("unknown")).toBeNull();
    expect(store.knownReleaseDateByHref("https://letterboxd.com/film/example-2025/")).toBe("2025-01-15");
    expect(store.knownReleaseDateByHref("https://letterboxd.com/film/unknown/")).toBeNull();
    expect(store.knownReleaseDateByHref("https://example.com/film/example-2025/")).toBeNull();
    store.close();

    const database = new DatabaseSync(path, { readOnly: true });
    const film = database.prepare("SELECT * FROM films WHERE id = 101").get() as Record<string, unknown>;
    expect(film).toMatchObject({
      slug: "example-2025",
      title: "Example",
      original_title: "Exemple",
      release_date: "2025-01-15",
      rating: 3.5,
      rating_count: 1000,
      watched_count: 5000,
      rating_dist_1: 1,
      rating_dist_5: 5,
      rating_dist_10: 10,
      fetched_at: 1767225600,
    });
    expect(rows(database, "SELECT name FROM genres JOIN film_genres ON id = genre_id WHERE film_id = 101 ORDER BY position"))
      .toEqual([{ name: "Drama" }, { name: "Thriller" }]);
    expect(rows(database, "SELECT name, is_primary FROM languages JOIN film_languages ON id = language_id WHERE film_id = 101 ORDER BY position"))
      .toEqual([{ name: "French", is_primary: 0 }, { name: "English", is_primary: 1 }]);
    expect(rows(database, "SELECT title FROM alternative_titles WHERE film_id = 101 ORDER BY position"))
      .toEqual([{ title: "Alt one" }, { title: "Alt two" }]);
    expect(rows(database, `
      SELECT people.name, characters.name AS character_name FROM people
      JOIN cast_members ON cast_members.person_id = people.id
      LEFT JOIN characters ON characters.id = cast_members.character_id
      WHERE cast_members.film_id = 101 ORDER BY cast_members.position`))
      .toEqual([{ name: "Actor One", character_name: "Character one" }, { name: "Actor Two", character_name: null }]);
    expect(rows(database, `
      SELECT roles.name AS role, people.name AS person FROM crew_members
      JOIN roles ON roles.id = role_id JOIN people ON people.id = person_id
      WHERE film_id = 101 ORDER BY roles.name, position`))
      .toEqual([
        { role: "Director", person: "Director One" },
        { role: "Writer", person: "Writer One" },
        { role: "Writer", person: "Writer Two" },
      ]);
    expect(rows(database, `
      SELECT date, release_types.name AS type, countries.name AS country, certifications.name AS certification, release_notes.note FROM releases
      JOIN release_types ON release_types.id = type_id JOIN countries ON countries.id = country_id
      LEFT JOIN certifications ON certifications.id = releases.certification_id
      LEFT JOIN release_notes ON release_notes.id = releases.note_id
      WHERE film_id = 101 ORDER BY date, country`))
      .toEqual([
        { date: "2025-01-10", type: "Premiere", country: "France", certification: null, note: "Festival" },
        { date: "2025-01-15", type: "Theatrical", country: "Canada", certification: "18A", note: null },
        { date: "2025-01-15", type: "Theatrical", country: "USA", certification: "R", note: null },
      ]);
    const reviewRows = database.prepare(`
      SELECT rank, rating_halves, username, display_name FROM reviews
      JOIN authors ON authors.id = author_id WHERE film_id = 101`).all() as { rank: number; rating_halves: number; username: string; display_name: string }[];
    expect(reviewRows).toHaveLength(1);
    expect(reviewRows[0]?.rank).toBe(1);
    expect(reviewRows[0]?.rating_halves).toBe(9);
    expect(reviewRows[0]?.username).toBe("reviewer");
    const block = database.prepare("SELECT bodies FROM review_bodies WHERE film_id = 101").get() as { bodies: Uint8Array };
    expect(unpackReviewBodies(block.bodies)).toEqual(["<p>Loved it</p>"]);
    database.close();
  });

  it("replaces a film's rows and deduplicates shared lookups on re-save", () => {
    const root = makeTempDir("letterboxd-sqlite-resave-");
    const path = archiveDatabasePath(root);
    const store = openArchiveStore(path);
    store.saveFilms([FILM]);
    const updated: FilmMetadata = {
      ...FILM,
      title: "Example retitled",
      genres: ["Drama"],
      cast: [{ name: "Actor One", url: "https://letterboxd.com/actor/actor-one/", character: "New character" }],
      popularReviews: [],
    };
    store.saveFilms([updated]);
    expect(store.filmCount()).toBe(1);
    store.close();

    const database = new DatabaseSync(path, { readOnly: true });
    expect(database.prepare("SELECT title FROM films WHERE id = 101").get()).toEqual({ title: "Example retitled" });
    expect(database.prepare("SELECT count(*) AS count FROM film_genres WHERE film_id = 101").get()).toEqual({ count: 1 });
    expect(database.prepare("SELECT count(*) AS count FROM genres").get()).toEqual({ count: 2 });
    expect(database.prepare("SELECT count(*) AS count FROM people").get()).toEqual({ count: 5 });
    expect(database.prepare("SELECT count(*) AS count FROM cast_members WHERE film_id = 101").get()).toEqual({ count: 1 });
    expect(database.prepare("SELECT count(*) AS count FROM reviews WHERE film_id = 101").get()).toEqual({ count: 0 });
    database.close();
  });

  it("keeps distinct films that share an IMDb and TMDB identifier", () => {
    const root = makeTempDir("letterboxd-shared-ids-");
    const path = archiveDatabasePath(root);
    const store = openArchiveStore(path);
    const second: FilmMetadata = {
      ...FILM,
      ids: { letterboxd: 202, slug: "example-2025-copy", imdb: FILM.ids.imdb, tmdb: FILM.ids.tmdb, tmdbType: FILM.ids.tmdbType },
      title: "Example copy",
      popularReviews: [{ ...FILM.popularReviews[0]!, viewingId: "654321" }],
    };
    store.saveFilms([FILM, second]);
    expect(store.filmCount()).toBe(2);
    store.close();
    const db = new DatabaseSync(path, { readOnly: true });
    expect(rows(db, "SELECT id, title FROM films WHERE imdb_id = ? ORDER BY id", "tt0000101"))
      .toEqual([{ id: 101, title: "Example" }, { id: 202, title: "Example copy" }]);
    expect(rows(db, "SELECT count(*) AS n FROM cast_members WHERE film_id = 101")).toEqual([{ n: 2 }]);
    expect(rows(db, "SELECT count(*) AS n FROM cast_members WHERE film_id = 202")).toEqual([{ n: 2 }]);
    const imdbIndex = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'films_imdb'").get() as { sql: string };
    expect(imdbIndex.sql).toMatch(/^CREATE INDEX/);
    expect(imdbIndex.sql).not.toContain("UNIQUE");
    const tmdbIndex = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'films_tmdb'").get() as { sql: string };
    expect(tmdbIndex.sql).toMatch(/^CREATE INDEX/);
    expect(tmdbIndex.sql).not.toContain("UNIQUE");
    db.close();
  });

  it("factors template artwork URLs and round-trips them exactly", () => {
    const poster = "https://a.ltrbxd.com/resized/film-poster/1/0/1/101-example-2025-0-600-0-900-crop.jpg?v=abcdef0123";
    const encoded = encodeArtworkUrl(poster, 101, "example-2025");
    expect(encoded).toBe("F:p:abcdef0123");
    expect(expandArtworkUrl(encoded, 101, "example-2025")).toBe(poster);
    const backdrop = "https://a.ltrbxd.com/resized/alternative-backdrop/1/0/1/tmdb/k3131-1920-1920-1080-1080-crop-000000.jpg?v=00f16aac60";
    expect(encodeArtworkUrl(backdrop, 101, "example-2025")).toBe("F:b:k3131:00f16aac60");
    expect(expandArtworkUrl("F:b:k3131:00f16aac60", 101, "example-2025")).toBe(backdrop);
    // Non-conforming URLs are stored verbatim, never factored.
    expect(encodeArtworkUrl("https://a.ltrbxd.com/poster.jpg", 101, "example-2025")).toBe("https://a.ltrbxd.com/poster.jpg");
    expect(encodeArtworkUrl(poster, 999, "example-2025")).toBe(poster);
    expect(encodeArtworkUrl(null, 101, "example-2025")).toBeNull();
    expect(expandArtworkUrl("https://a.ltrbxd.com/poster.jpg", 101, "example-2025")).toBe("https://a.ltrbxd.com/poster.jpg");
  });

  it("rejects a slug owned by a different film without deleting either film", () => {
    const root = makeTempDir("letterboxd-slug-conflict-");
    const path = archiveDatabasePath(root);
    const store = openArchiveStore(path);
    store.saveFilms([FILM]);
    const conflicting: FilmMetadata = { ...FILM, ids: { ...FILM.ids, letterboxd: 303 } };
    expect(() => store.saveFilms([conflicting])).toThrow(/UNIQUE constraint failed: films\.slug/);
    expect(store.filmCount()).toBe(1);
    store.close();
    const db = new DatabaseSync(path, { readOnly: true });
    expect(db.prepare("SELECT title FROM films WHERE id = 101").get()).toEqual({ title: "Example" });
    expect(db.prepare("SELECT count(*) AS n FROM cast_members WHERE film_id = 101").get()).toEqual({ n: 2 });
    db.close();
  });

  it("rolls back a batch when a film is invalid", () => {
    const root = makeTempDir("letterboxd-sqlite-rollback-");
    const path = archiveDatabasePath(root);
    const store = openArchiveStore(path);
    const invalid: FilmMetadata = { ...FILM, ids: { ...FILM.ids, letterboxd: 102, slug: "invalid-2025" }, popularReviews: [{ ...FILM.popularReviews[0]!, viewingId: "not-a-number" }] };
    expect(() => store.saveFilms([FILM, invalid])).toThrow(/viewing id/iu);
    expect(store.filmCount()).toBe(0);
    store.saveFilms([FILM]);
    expect(store.filmCount()).toBe(1);
    store.close();
    const database = new DatabaseSync(path, { readOnly: true });
    expect(database.prepare("SELECT count(*) AS count FROM film_genres WHERE film_id = 101").get()).toEqual({ count: 2 });
    database.close();
  });

  it("deduplicates repeated taxonomy names from source data", () => {
    const root = makeTempDir("letterboxd-sqlite-dedupe-");
    const path = archiveDatabasePath(root);
    const store = openArchiveStore(path);
    const duplicated: FilmMetadata = { ...FILM, studios: ["Studio one", "Studio one", "Studio two"] };
    store.saveFilms([duplicated]);
    store.close();
    const database = new DatabaseSync(path, { readOnly: true });
    expect(rows(database, "SELECT name FROM studios JOIN film_studios ON id = studio_id WHERE film_id = 101 ORDER BY position"))
      .toEqual([{ name: "Studio one" }, { name: "Studio two" }]);
    database.close();
  });

  it("stores and clears scan positions per release year", () => {
    const root = makeTempDir("letterboxd-sqlite-scanpos-");
    const store = openArchiveStore(archiveDatabasePath(root));
    expect(store.scanPosition(2026)).toBeNull();
    store.saveScanPosition(2026, 41, "https://letterboxd.com/film/example/");
    expect(store.scanPosition(2026)).toEqual({ lastPage: 41, lastHref: "https://letterboxd.com/film/example/" });
    expect(store.scanPosition(2025)).toBeNull();
    store.saveScanPosition(2026, 87, "https://letterboxd.com/film/later/");
    expect(store.scanPosition(2026)?.lastPage).toBe(87);
    store.clearScanPosition(2026);
    expect(store.scanPosition(2026)).toBeNull();
    store.close();
  });

  it("drops scan state that an older build's month scan may have written, once", () => {
    const path = archiveDatabasePath(makeTempDir("letterboxd-month-positions-"));
    openArchiveStore(path).close();
    const database = new DatabaseSync(path);
    database.exec(`
      DELETE FROM meta WHERE key = 'scan_positions_scope';
      INSERT INTO scans VALUES (2025, 1, 100, 1), (2025, 0, 200, 1), (2024, 0, 100, 1), (2024, 6, 200, 1);
      INSERT INTO scan_positions VALUES (2025, 7, 'https://letterboxd.com/film/a/'), (2023, 4, 'https://letterboxd.com/film/b/');
    `);
    database.close();

    const repaired = openArchiveStore(path);
    expect(repaired.completedYears()).toEqual(new Set([2024]));
    expect([repaired.scanPosition(2025), repaired.scanPosition(2023)]).toEqual([null, null]);
    repaired.recordScan(2023, 6, 1);
    repaired.saveScanPosition(2023, 9, "https://letterboxd.com/film/c/");
    repaired.close();

    const reopened = openArchiveStore(path);
    expect(reopened.scanPosition(2023)?.lastPage).toBe(9);
    reopened.close();
  });

  it("reconstructs reviews, artwork, releases, and cast through read APIs", () => {
    const root = makeTempDir("letterboxd-read-apis-");
    const store = openArchiveStore(archiveDatabasePath(root));
    store.saveFilms([FILM]);
    expect(store.filmReviews(101)).toEqual([{
      viewingId: "123456", rank: 1, authorUsername: "reviewer", authorDisplayName: "A Reviewer",
      ratingHalves: 9, bodyHtml: "<p>Loved it</p>", language: "en", containsSpoilers: false,
      likeCount: 100, commentCount: 5,
    }]);
    expect(store.filmArtwork(101)).toEqual({
      posterUrl: "https://a.ltrbxd.com/poster.jpg", backdropUrl: "https://a.ltrbxd.com/backdrop.jpg",
    });
    expect(store.filmArtwork(999)).toBeNull();
    expect(store.filmReleases(101)).toEqual([
      { date: "2025-01-10", type: "Premiere", country: "France", certification: null, note: "Festival" },
      { date: "2025-01-15", type: "Theatrical", country: "Canada", certification: "18A", note: null },
      { date: "2025-01-15", type: "Theatrical", country: "USA", certification: "R", note: null },
    ]);
    expect(store.filmCast(101)).toEqual([
      { position: 0, personPath: "/actor/actor-one/", personName: "Actor One", character: "Character one" },
      { position: 1, personPath: "/actor/actor-two/", personName: "Actor Two", character: null },
    ]);
    expect(store.filmReviews(999)).toEqual([]);
    store.close();
  });

  it("keeps bodies with their own review when ranks are duplicated or unsorted", () => {
    const root = makeTempDir("letterboxd-dup-rank-");
    const store = openArchiveStore(archiveDatabasePath(root));
    const duplicated: FilmMetadata = {
      ...FILM,
      popularReviews: [
        { rank: 2, viewingId: "222", authorUsername: "second", authorDisplayName: "Second", rating: 3, bodyHtml: "<p>second body</p>", language: "en", containsSpoilers: false, likeCount: 1, commentCount: 0 },
        { rank: 1, viewingId: "333", authorUsername: "first", authorDisplayName: "First", rating: 5, bodyHtml: "<p>first body</p>", language: "en", containsSpoilers: false, likeCount: 2, commentCount: 0 },
        { rank: 1, viewingId: "111", authorUsername: "earlier", authorDisplayName: "Earlier", rating: 4, bodyHtml: "<p>earlier body</p>", language: "en", containsSpoilers: false, likeCount: 3, commentCount: 0 },
      ],
    };
    store.saveFilms([duplicated]);
    const reviews = store.filmReviews(101);
    expect(reviews.map((review) => [review.viewingId, review.rank, review.bodyHtml])).toEqual([
      ["111", 1, "<p>earlier body</p>"],
      ["333", 1, "<p>first body</p>"],
      ["222", 2, "<p>second body</p>"],
    ]);
    store.close();
  });

  it("rejects an archive written by another schema version", () => {
    const root = makeTempDir("letterboxd-sqlite-version-");
    const path = archiveDatabasePath(root);
    const store = openArchiveStore(path);
    store.close();
    const database = new DatabaseSync(path);
    database.prepare("UPDATE meta SET value = '2' WHERE key = 'schema_version'").run();
    database.close();
    expect(() => openArchiveStore(path)).toThrow(/schema version 2/iu);
  });
});
