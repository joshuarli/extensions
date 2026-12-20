import { DatabaseSync } from "node:sqlite";
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { makeTempDir } from "../../lib/test/tmp.ts";
import { archiveDatabasePath, openArchiveStore } from "../src/sqlite-store.ts";
import type { FilmMetadata } from "../../letterboxd-archive-core/src/model.ts";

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

const V4_SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS films (
  id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL, original_title TEXT,
  year INTEGER, release_date TEXT, runtime_minutes INTEGER, tagline TEXT, synopsis TEXT,
  poster_url TEXT, backdrop_url TEXT, imdb_id TEXT, tmdb_id INTEGER, tmdb_type TEXT,
  rating REAL, rating_count INTEGER, review_count INTEGER,
  rating_dist_1 INTEGER, rating_dist_2 INTEGER, rating_dist_3 INTEGER, rating_dist_4 INTEGER,
  rating_dist_5 INTEGER, rating_dist_6 INTEGER, rating_dist_7 INTEGER, rating_dist_8 INTEGER,
  rating_dist_9 INTEGER, rating_dist_10 INTEGER,
  watched_count INTEGER, listed_count INTEGER, liked_count INTEGER, fetched_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS people (id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS roles (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS genres (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS themes (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS studios (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS countries (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS languages (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS release_types (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS authors (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS film_genres (film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, genre_id INTEGER NOT NULL REFERENCES genres(id), position INTEGER NOT NULL, PRIMARY KEY (film_id, genre_id));
CREATE TABLE IF NOT EXISTS film_themes (film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, theme_id INTEGER NOT NULL REFERENCES themes(id), position INTEGER NOT NULL, PRIMARY KEY (film_id, theme_id));
CREATE TABLE IF NOT EXISTS film_studios (film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, studio_id INTEGER NOT NULL REFERENCES studios(id), position INTEGER NOT NULL, PRIMARY KEY (film_id, studio_id));
CREATE TABLE IF NOT EXISTS film_countries (film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, country_id INTEGER NOT NULL REFERENCES countries(id), position INTEGER NOT NULL, PRIMARY KEY (film_id, country_id));
CREATE TABLE IF NOT EXISTS film_languages (film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, language_id INTEGER NOT NULL REFERENCES languages(id), position INTEGER NOT NULL, is_primary INTEGER NOT NULL CHECK (is_primary IN (0, 1)), PRIMARY KEY (film_id, language_id));
CREATE TABLE IF NOT EXISTS alternative_titles (film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, position INTEGER NOT NULL, title TEXT NOT NULL, PRIMARY KEY (film_id, position));
CREATE TABLE IF NOT EXISTS cast_members (film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, person_id INTEGER NOT NULL REFERENCES people(id), position INTEGER NOT NULL, character_name TEXT, PRIMARY KEY (film_id, position));
CREATE INDEX IF NOT EXISTS cast_members_person ON cast_members(person_id);
CREATE TABLE IF NOT EXISTS crew_members (film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, role_id INTEGER NOT NULL REFERENCES roles(id), person_id INTEGER NOT NULL REFERENCES people(id), position INTEGER NOT NULL, PRIMARY KEY (film_id, role_id, position));
CREATE INDEX IF NOT EXISTS crew_members_person ON crew_members(person_id);
CREATE TABLE IF NOT EXISTS releases (film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, date TEXT NOT NULL, type_id INTEGER NOT NULL REFERENCES release_types(id), country_id INTEGER REFERENCES countries(id), certification TEXT, note TEXT);
CREATE INDEX IF NOT EXISTS releases_film ON releases(film_id);
CREATE TABLE IF NOT EXISTS reviews (viewing_id INTEGER PRIMARY KEY, film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, author_id INTEGER NOT NULL REFERENCES authors(id), rank INTEGER NOT NULL, rating_halves INTEGER CHECK (rating_halves BETWEEN 1 AND 10), body_html BLOB NOT NULL, language TEXT, spoilers INTEGER NOT NULL CHECK (spoilers IN (0, 1)), like_count INTEGER NOT NULL, comment_count INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS reviews_film ON reviews(film_id, rank);
CREATE TABLE IF NOT EXISTS scans (year INTEGER NOT NULL, month INTEGER NOT NULL, finished_at INTEGER NOT NULL, film_count INTEGER NOT NULL, PRIMARY KEY (year, month));
CREATE TABLE IF NOT EXISTS scan_positions (year INTEGER PRIMARY KEY, last_page INTEGER NOT NULL, last_href TEXT NOT NULL);
`;

/** Build a populated v4 archive directly, bypassing the v5 store. */
function buildV4(path: string): void {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec(V4_SCHEMA);
  db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '4')").run();
  db.prepare(`INSERT INTO films (
    id, slug, title, original_title, year, release_date, runtime_minutes, tagline, synopsis,
    poster_url, backdrop_url, imdb_id, tmdb_id, tmdb_type, rating, rating_count, review_count,
    rating_dist_1, rating_dist_2, rating_dist_3, rating_dist_4, rating_dist_5,
    rating_dist_6, rating_dist_7, rating_dist_8, rating_dist_9, rating_dist_10,
    watched_count, listed_count, liked_count, fetched_at
  ) VALUES (101, 'example-2025', 'Example', 'Exemple', 2025, '2025-01-15', 95, 'A tagline', 'A synopsis',
    'https://a.ltrbxd.com/poster.jpg', 'https://a.ltrbxd.com/backdrop.jpg', 'tt0000101', 55, 'movie', 3.5, 1000, 200,
    1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 5000, 600, 700, 1767225600)`).run();
  db.prepare("INSERT INTO people (id, path, name) VALUES (1, '/actor/actor-one/', 'Actor One'), (2, '/actor/actor-two/', 'Actor Two'), (3, '/director/director-one/', 'Director One'), (4, '/writer/writer-one/', 'Writer One'), (5, '/writer/writer-two/', 'Writer Two')").run();
  db.prepare("INSERT INTO roles (id, name) VALUES (1, 'Director'), (2, 'Writer')").run();
  db.prepare("INSERT INTO genres (id, name) VALUES (1, 'Drama'), (2, 'Thriller')").run();
  db.prepare("INSERT INTO themes (id, name) VALUES (1, 'Theme one')").run();
  db.prepare("INSERT INTO studios (id, name) VALUES (1, 'Studio one')").run();
  db.prepare("INSERT INTO countries (id, name) VALUES (1, 'USA'), (2, 'France'), (3, 'Canada')").run();
  db.prepare("INSERT INTO languages (id, name) VALUES (1, 'French'), (2, 'English')").run();
  db.prepare("INSERT INTO release_types (id, name) VALUES (1, 'Premiere'), (2, 'Theatrical')").run();
  db.prepare("INSERT INTO authors (id, username, display_name) VALUES (1, 'reviewer', 'A Reviewer')").run();
  db.prepare("INSERT INTO film_genres VALUES (101, 1, 0), (101, 2, 1)").run();
  db.prepare("INSERT INTO film_themes VALUES (101, 1, 0)").run();
  db.prepare("INSERT INTO film_studios VALUES (101, 1, 0)").run();
  db.prepare("INSERT INTO film_countries VALUES (101, 1, 0), (101, 2, 1)").run();
  db.prepare("INSERT INTO film_languages VALUES (101, 1, 0, 0), (101, 2, 1, 1)").run();
  db.prepare("INSERT INTO alternative_titles VALUES (101, 0, 'Alt one'), (101, 1, 'Alt two')").run();
  db.prepare("INSERT INTO cast_members VALUES (101, 1, 0, 'Character one'), (101, 2, 1, NULL)").run();
  db.prepare("INSERT INTO crew_members VALUES (101, 1, 3, 0), (101, 2, 4, 0), (101, 2, 5, 1)").run();
  db.prepare("INSERT INTO releases VALUES (101, '2025-01-10', 1, 2, NULL, 'Festival'), (101, '2025-01-15', 2, 1, 'R', NULL), (101, '2025-01-15', 2, 3, '18A', NULL)").run();
  db.prepare("INSERT INTO reviews VALUES (123456, 101, 1, 1, 9, ?, 'en', 0, 100, 5)").run(deflateSync("<p>Loved it</p>"));
  db.prepare("INSERT INTO scans VALUES (2025, 0, 1767225600, 1)").run();
  db.prepare("INSERT INTO scan_positions VALUES (2025, 41, 'https://letterboxd.com/film/example/')").run();
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
}

describe("v4 -> v5 migration", () => {
  it("preserves every record and converts relation tables to WITHOUT ROWID", () => {
    const root = makeTempDir("letterboxd-migration-");
    const path = archiveDatabasePath(root);
    buildV4(path);
    const store = openArchiveStore(path);
    expect(store.filmCount()).toBe(1);
    expect(store.knownReleaseDate("example-2025")).toBe("2025-01-15");
    expect(store.completedYears()).toEqual(new Set([2025]));
    expect(store.scanPosition(2025)).toEqual({ lastPage: 41, lastHref: "https://letterboxd.com/film/example/" });
    store.close();

    const db = new DatabaseSync(path, { readOnly: true });
    expect(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()).toEqual({ value: "9" });
    expect(db.prepare("SELECT count(*) AS n FROM review_bodies").get()).toEqual({ n: 1 });
    expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    const castSql = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'cast_members'").get() as { sql: string };
    expect(castSql.sql).toContain("WITHOUT ROWID");
    expect(db.prepare("SELECT count(*) AS n FROM film_genres").get()).toEqual({ n: 2 });
    expect(db.prepare("SELECT count(*) AS n FROM cast_members").get()).toEqual({ n: 2 });
    expect(db.prepare("SELECT count(*) AS n FROM crew_members").get()).toEqual({ n: 3 });
    expect(db.prepare("SELECT count(*) AS n FROM releases").get()).toEqual({ n: 3 });
    expect(db.prepare("SELECT count(*) AS n FROM reviews").get()).toEqual({ n: 1 });
    expect(db.prepare("SELECT count(*) AS n FROM films_fts").get()).toEqual({ n: 1 });
    expect(db.prepare("SELECT film_id FROM films_fts WHERE films_fts MATCH 'Example'").all()).toEqual([{ film_id: 101 }]);
    expect(db.prepare("SELECT film_id FROM films_fts WHERE films_fts MATCH 'Alt'").all()).toEqual([{ film_id: 101 }]);
    expect(db.prepare("SELECT title FROM films WHERE imdb_id = 'tt0000101'").get()).toEqual({ title: "Example" });
    expect(db.prepare("SELECT title FROM films WHERE tmdb_id = 55 AND tmdb_type = 'movie'").get()).toEqual({ title: "Example" });
    db.close();
  });

  it("is idempotent: reopening a v5 archive does not re-migrate", () => {
    const root = makeTempDir("letterboxd-migration-idem-");
    const path = archiveDatabasePath(root);
    buildV4(path);
    openArchiveStore(path).close();
    const store = openArchiveStore(path);
    expect(store.filmCount()).toBe(1);
    store.close();
  });

  it("rebuildFts repopulates search after a save", () => {
    const root = makeTempDir("letterboxd-fts-");
    const store = openArchiveStore(archiveDatabasePath(root));
    store.saveFilms([FILM]);
    store.rebuildFts();
    store.close();
    const db = new DatabaseSync(archiveDatabasePath(root), { readOnly: true });
    expect(db.prepare("SELECT film_id FROM films_fts WHERE films_fts MATCH 'Example'").all()).toEqual([{ film_id: 101 }]);
    expect(db.prepare("SELECT film_id FROM films_fts WHERE films_fts MATCH 'Alt'").all()).toEqual([{ film_id: 101 }]);
    db.close();
  });

  it.each([
    "5",
    "6",
    "7",
    "8",
  ] as const)("interrupts after version %s and resumes to v9", (version) => {
    const root = makeTempDir("letterboxd-interrupt-");
    const path = archiveDatabasePath(root);
    buildV4(path);
    const db = new DatabaseSync(path);
    db.exec("BEGIN IMMEDIATE");
    db.exec("UPDATE meta SET value = '" + version + "' WHERE key = 'schema_version'");
    db.exec("COMMIT");
    db.close();
    // A pre-stamped DB with the old shape must still migrate: the marker
    // column check, not the version alone, decides whether work remains.
    const store = openArchiveStore(path);
    expect(store.filmCount()).toBe(1);
    expect(store.filmReviews(101)).toEqual([expect.objectContaining({ viewingId: "123456", bodyHtml: "<p>Loved it</p>" })]);
    store.close();
    const check = new DatabaseSync(path, { readOnly: true });
    expect(check.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()).toEqual({ value: "9" });
    expect(check.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    check.close();
  });

  it("repairs a database incorrectly stamped v9 with a v4 shape", () => {
    const root = makeTempDir("letterboxd-false-v9-");
    const path = archiveDatabasePath(root);
    buildV4(path);
    const db = new DatabaseSync(path);
    db.prepare("UPDATE meta SET value = '9' WHERE key = 'schema_version'").run();
    db.close();
    const store = openArchiveStore(path);
    expect(store.filmCount()).toBe(1);
    expect(store.filmReviews(101)).toEqual([expect.objectContaining({ viewingId: "123456", bodyHtml: "<p>Loved it</p>" })]);
    expect(store.filmArtwork(101)).toEqual({
      posterUrl: "https://a.ltrbxd.com/poster.jpg", backdropUrl: "https://a.ltrbxd.com/backdrop.jpg",
    });
    store.close();
    const check = new DatabaseSync(path, { readOnly: true });
    expect(check.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()).toEqual({ value: "9" });
    expect(check.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    check.close();
  });

  it("rejects a future schema version without modifying the file", () => {
    const root = makeTempDir("letterboxd-future-");
    const path = archiveDatabasePath(root);
    buildV4(path);
    const db = new DatabaseSync(path);
    db.prepare("UPDATE meta SET value = '99' WHERE key = 'schema_version'").run();
    db.close();
    expect(() => openArchiveStore(path)).toThrow(/schema version 99/);
    const check = new DatabaseSync(path, { readOnly: true });
    expect(check.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()).toEqual({ value: "99" });
    check.close();
  });
});
