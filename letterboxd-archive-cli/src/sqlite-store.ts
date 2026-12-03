import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { deflateSync } from "node:zlib";
import type { FilmMetadata } from "../../letterboxd-archive-core/src/model.ts";

export const ARCHIVE_SCHEMA_VERSION = 4;

export function archiveDatabasePath(root: string): string {
  return join(root, "letterboxd.sqlite");
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS films (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  original_title TEXT,
  year INTEGER,
  release_date TEXT,
  runtime_minutes INTEGER,
  tagline TEXT,
  synopsis TEXT,
  poster_url TEXT,
  backdrop_url TEXT,
  imdb_id TEXT,
  tmdb_id INTEGER,
  tmdb_type TEXT,
  rating REAL,
  rating_count INTEGER,
  review_count INTEGER,
  rating_dist_1 INTEGER,
  rating_dist_2 INTEGER,
  rating_dist_3 INTEGER,
  rating_dist_4 INTEGER,
  rating_dist_5 INTEGER,
  rating_dist_6 INTEGER,
  rating_dist_7 INTEGER,
  rating_dist_8 INTEGER,
  rating_dist_9 INTEGER,
  rating_dist_10 INTEGER,
  watched_count INTEGER,
  listed_count INTEGER,
  liked_count INTEGER,
  fetched_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS people (
  id INTEGER PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS roles (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS genres (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS themes (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS studios (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS countries (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS languages (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS release_types (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS authors (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS film_genres (
  film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
  genre_id INTEGER NOT NULL REFERENCES genres(id),
  position INTEGER NOT NULL,
  PRIMARY KEY (film_id, genre_id)
);
CREATE TABLE IF NOT EXISTS film_themes (
  film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
  theme_id INTEGER NOT NULL REFERENCES themes(id),
  position INTEGER NOT NULL,
  PRIMARY KEY (film_id, theme_id)
);
CREATE TABLE IF NOT EXISTS film_studios (
  film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
  studio_id INTEGER NOT NULL REFERENCES studios(id),
  position INTEGER NOT NULL,
  PRIMARY KEY (film_id, studio_id)
);
CREATE TABLE IF NOT EXISTS film_countries (
  film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
  country_id INTEGER NOT NULL REFERENCES countries(id),
  position INTEGER NOT NULL,
  PRIMARY KEY (film_id, country_id)
);
CREATE TABLE IF NOT EXISTS film_languages (
  film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
  language_id INTEGER NOT NULL REFERENCES languages(id),
  position INTEGER NOT NULL,
  is_primary INTEGER NOT NULL CHECK (is_primary IN (0, 1)),
  PRIMARY KEY (film_id, language_id)
);
CREATE TABLE IF NOT EXISTS alternative_titles (
  film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  title TEXT NOT NULL,
  PRIMARY KEY (film_id, position)
);
CREATE TABLE IF NOT EXISTS cast_members (
  film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
  person_id INTEGER NOT NULL REFERENCES people(id),
  position INTEGER NOT NULL,
  character_name TEXT,
  PRIMARY KEY (film_id, position)
);
CREATE INDEX IF NOT EXISTS cast_members_person ON cast_members(person_id);
CREATE TABLE IF NOT EXISTS crew_members (
  film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
  role_id INTEGER NOT NULL REFERENCES roles(id),
  person_id INTEGER NOT NULL REFERENCES people(id),
  position INTEGER NOT NULL,
  PRIMARY KEY (film_id, role_id, position)
);
CREATE INDEX IF NOT EXISTS crew_members_person ON crew_members(person_id);
CREATE TABLE IF NOT EXISTS releases (
  film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  type_id INTEGER NOT NULL REFERENCES release_types(id),
  country_id INTEGER REFERENCES countries(id),
  certification TEXT,
  note TEXT
);
CREATE INDEX IF NOT EXISTS releases_film ON releases(film_id);
CREATE TABLE IF NOT EXISTS reviews (
  viewing_id INTEGER PRIMARY KEY,
  film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
  author_id INTEGER NOT NULL REFERENCES authors(id),
  rank INTEGER NOT NULL,
  rating_halves INTEGER CHECK (rating_halves BETWEEN 1 AND 10),
  body_html BLOB NOT NULL,
  language TEXT,
  spoilers INTEGER NOT NULL CHECK (spoilers IN (0, 1)),
  like_count INTEGER NOT NULL,
  comment_count INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS reviews_film ON reviews(film_id, rank);
CREATE TABLE IF NOT EXISTS scans (
  year INTEGER NOT NULL,
  month INTEGER NOT NULL,
  finished_at INTEGER NOT NULL,
  film_count INTEGER NOT NULL,
  PRIMARY KEY (year, month)
);
CREATE TABLE IF NOT EXISTS scan_positions (
  year INTEGER PRIMARY KEY,
  last_page INTEGER NOT NULL,
  last_href TEXT NOT NULL
);
`;

const CHILD_TABLES = [
  "film_genres",
  "film_themes",
  "film_studios",
  "film_countries",
  "film_languages",
  "alternative_titles",
  "cast_members",
  "crew_members",
  "releases",
  "reviews",
] as const;

export interface ArchiveStore {
  saveFilms(films: readonly FilmMetadata[]): void;
  knownReleaseDates(): Map<string, string>;
  filmCount(): number;
  completedYears(): Set<number>;
  recordScan(year: number, month: number, filmCount: number): void;
  scanPosition(year: number): { lastPage: number; lastHref: string } | null;
  saveScanPosition(year: number, lastPage: number, lastHref: string): void;
  clearScanPosition(year: number): void;
  close(): void;
}

export function openArchiveStore(path: string): ArchiveStore {
  const database = new DatabaseSync(path);
  database.exec("PRAGMA journal_mode = WAL");
  database.exec("PRAGMA foreign_keys = ON");
  database.exec("PRAGMA busy_timeout = 5000");
  database.exec("PRAGMA synchronous = NORMAL");
  database.exec(SCHEMA);
  const version = database.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string } | undefined;
  if (version === undefined) {
    database.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', ?)").run(String(ARCHIVE_SCHEMA_VERSION));
  } else if (version.value !== String(ARCHIVE_SCHEMA_VERSION)) {
    database.close();
    throw new Error("Letterboxd archive at " + path + " has schema version " + version.value
      + "; this build writes version " + ARCHIVE_SCHEMA_VERSION + ". Move it aside or export what you need first.");
  }

  const lookupCaches = new Map<string, Map<string, number>>();
  function lookup(table: string, keyColumn: string, key: string): number {
    let cache = lookupCaches.get(table);
    if (cache === undefined) {
      cache = new Map();
      lookupCaches.set(table, cache);
    }
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    const select = database.prepare("SELECT id FROM " + table + " WHERE " + keyColumn + " = ?");
    const row = select.get(key) as { id: number } | undefined;
    if (row !== undefined) {
      cache.set(key, row.id);
      return row.id;
    }
    const inserted = database.prepare("INSERT INTO " + table + " (" + keyColumn + ") VALUES (?)").run(key);
    const id = Number(inserted.lastInsertRowid);
    cache.set(key, id);
    return id;
  }

  function person(pathValue: string, name: string): number {
    const cacheKey = pathValue;
    let cache = lookupCaches.get("people");
    if (cache === undefined) {
      cache = new Map();
      lookupCaches.set("people", cache);
    }
    const cached = cache.get(cacheKey);
    if (cached !== undefined) return cached;
    const row = database.prepare("SELECT id, name FROM people WHERE path = ?").get(pathValue) as { id: number; name: string } | undefined;
    if (row !== undefined) {
      if (row.name !== name) database.prepare("UPDATE people SET name = ? WHERE id = ?").run(name, row.id);
      cache.set(cacheKey, row.id);
      return row.id;
    }
    const inserted = database.prepare("INSERT INTO people (path, name) VALUES (?, ?)").run(pathValue, name);
    const id = Number(inserted.lastInsertRowid);
    cache.set(cacheKey, id);
    return id;
  }

  function personPath(url: string): string {
    return new URL(url).pathname;
  }

  function distributionBuckets(film: FilmMetadata): readonly (number | null)[] {
    const distribution = film.ratings?.distribution ?? [];
    if (distribution.length === 0) return Array.from({ length: 10 }, () => null);
    if (distribution.length !== 10) throw new Error("Film has " + distribution.length + " rating buckets instead of 10: " + film.ids.slug);
    return distribution;
  }

  function author(username: string, displayName: string): number {
    let cache = lookupCaches.get("authors");
    if (cache === undefined) {
      cache = new Map();
      lookupCaches.set("authors", cache);
    }
    const cached = cache.get(username);
    if (cached !== undefined) return cached;
    const row = database.prepare("SELECT id, display_name FROM authors WHERE username = ?").get(username) as { id: number; display_name: string } | undefined;
    if (row !== undefined) {
      if (row.display_name !== displayName) database.prepare("UPDATE authors SET display_name = ? WHERE id = ?").run(displayName, row.id);
      cache.set(username, row.id);
      return row.id;
    }
    const inserted = database.prepare("INSERT INTO authors (username, display_name) VALUES (?, ?)").run(username, displayName);
    const id = Number(inserted.lastInsertRowid);
    cache.set(username, id);
    return id;
  }

  const statements = {
    film: database.prepare(`INSERT OR REPLACE INTO films (
      id, slug, title, original_title, year, release_date, runtime_minutes, tagline, synopsis,
      poster_url, backdrop_url, imdb_id, tmdb_id, tmdb_type, rating, rating_count, review_count,
      rating_dist_1, rating_dist_2, rating_dist_3, rating_dist_4, rating_dist_5,
      rating_dist_6, rating_dist_7, rating_dist_8, rating_dist_9, rating_dist_10,
      watched_count, listed_count, liked_count, fetched_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    genre: database.prepare("INSERT INTO film_genres (film_id, genre_id, position) VALUES (?, ?, ?)"),
    theme: database.prepare("INSERT INTO film_themes (film_id, theme_id, position) VALUES (?, ?, ?)"),
    studio: database.prepare("INSERT INTO film_studios (film_id, studio_id, position) VALUES (?, ?, ?)"),
    country: database.prepare("INSERT INTO film_countries (film_id, country_id, position) VALUES (?, ?, ?)"),
    language: database.prepare("INSERT INTO film_languages (film_id, language_id, position, is_primary) VALUES (?, ?, ?, ?)"),
    alternativeTitle: database.prepare("INSERT INTO alternative_titles (film_id, position, title) VALUES (?, ?, ?)"),
    cast: database.prepare("INSERT INTO cast_members (film_id, person_id, position, character_name) VALUES (?, ?, ?, ?)"),
    crew: database.prepare("INSERT INTO crew_members (film_id, role_id, person_id, position) VALUES (?, ?, ?, ?)"),
    release: database.prepare("INSERT INTO releases (film_id, date, type_id, country_id, certification, note) VALUES (?, ?, ?, ?, ?, ?)"),
    review: database.prepare(`INSERT INTO reviews (
      viewing_id, film_id, author_id, rank, rating_halves, body_html, language, spoilers, like_count, comment_count
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  };
  const childDeletes = CHILD_TABLES.map((table) => database.prepare("DELETE FROM " + table + " WHERE film_id = ?"));

  function dedupe(values: readonly string[]): string[] {
    return Array.from(new Set(values));
  }

  function saveOne(film: FilmMetadata): void {
    const id = film.ids.letterboxd;
    for (const statement of childDeletes) statement.run(id);
    const fetchedAt = Math.floor(Date.parse(film.capturedAt) / 1000);
    if (!Number.isFinite(fetchedAt)) throw new Error("Film has an unreadable capturedAt timestamp: " + film.ids.slug);
    statements.film.run(
      id,
      film.ids.slug,
      film.title,
      film.originalTitle,
      film.year,
      film.releaseDate,
      film.runtimeMinutes,
      film.tagline,
      film.synopsis,
      film.artwork.posterUrl,
      film.artwork.backdropUrl,
      film.ids.imdb,
      film.ids.tmdb,
      film.ids.tmdbType,
      film.ratings?.value ?? null,
      film.ratings?.count ?? null,
      film.ratings?.reviewCount ?? null,
      ...distributionBuckets(film),
      film.statistics?.watched ?? null,
      film.statistics?.listed ?? null,
      film.statistics?.liked ?? null,
      fetchedAt,
    );
    dedupe(film.genres).forEach((name, index) => statements.genre.run(id, lookup("genres", "name", name), index));
    dedupe(film.themes).forEach((name, index) => statements.theme.run(id, lookup("themes", "name", name), index));
    dedupe(film.studios).forEach((name, index) => statements.studio.run(id, lookup("studios", "name", name), index));
    dedupe(film.countries).forEach((name, index) => statements.country.run(id, lookup("countries", "name", name), index));
    dedupe(film.spokenLanguages).forEach((name, index) => {
      statements.language.run(id, lookup("languages", "name", name), index, name === film.primaryLanguage ? 1 : 0);
    });
    if (film.primaryLanguage !== null && !film.spokenLanguages.includes(film.primaryLanguage)) {
      statements.language.run(id, lookup("languages", "name", film.primaryLanguage), -1, 1);
    }
    film.alternativeTitles.forEach((title, index) => statements.alternativeTitle.run(id, index, title));
    film.cast.forEach((member, index) => {
      statements.cast.run(id, person(personPath(member.url), member.name), index, member.character);
    });
    for (const credit of film.crew) {
      const roleId = lookup("roles", "name", credit.role);
      credit.people.forEach((member, index) => {
        statements.crew.run(id, roleId, person(personPath(member.url), member.name), index);
      });
    }
    for (const release of film.releases) {
      const typeId = lookup("release_types", "name", release.type);
      if (release.countries.length === 0) {
        statements.release.run(id, release.date, typeId, null, null, null);
      }
      for (const country of release.countries) {
        statements.release.run(id, release.date, typeId, lookup("countries", "name", country.name), country.certification, country.note);
      }
    }
    for (const review of film.popularReviews) {
      const viewingId = Number(review.viewingId);
      if (!Number.isSafeInteger(viewingId)) throw new Error("Review has a non-numeric viewing id: " + review.viewingId);
      statements.review.run(
        viewingId,
        id,
        author(review.authorUsername, review.authorDisplayName),
        review.rank,
        review.rating === null ? null : Math.round(review.rating * 2),
        deflateSync(review.bodyHtml),
        review.language,
        review.containsSpoilers ? 1 : 0,
        review.likeCount,
        review.commentCount,
      );
    }
  }

  return {
    saveFilms(films) {
      if (films.length === 0) return;
      database.exec("BEGIN IMMEDIATE");
      try {
        for (const film of films) saveOne(film);
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        lookupCaches.clear();
        throw error;
      }
    },
    knownReleaseDates() {
      const rows = database.prepare("SELECT slug, release_date FROM films WHERE release_date IS NOT NULL").all() as { slug: string; release_date: string }[];
      return new Map(rows.map((row) => ["https://letterboxd.com/film/" + row.slug + "/", row.release_date]));
    },
    filmCount() {
      const row = database.prepare("SELECT count(*) AS count FROM films").get() as { count: number };
      return row.count;
    },
    completedYears() {
      const rows = database.prepare("SELECT year FROM scans WHERE month = 0").all() as { year: number }[];
      return new Set(rows.map((row) => row.year));
    },
    recordScan(year, month, filmCount) {
      database.prepare("INSERT OR REPLACE INTO scans (year, month, finished_at, film_count) VALUES (?, ?, ?, ?)")
        .run(year, month, Math.floor(Date.now() / 1000), filmCount);
    },
    scanPosition(year) {
      const row = database.prepare("SELECT last_page, last_href FROM scan_positions WHERE year = ?").get(year) as { last_page: number; last_href: string } | undefined;
      return row === undefined ? null : { lastPage: row.last_page, lastHref: row.last_href };
    },
    saveScanPosition(year, lastPage, lastHref) {
      database.prepare("INSERT OR REPLACE INTO scan_positions (year, last_page, last_href) VALUES (?, ?, ?)")
        .run(year, lastPage, lastHref);
    },
    clearScanPosition(year) {
      database.prepare("DELETE FROM scan_positions WHERE year = ?").run(year);
    },
    close() {
      database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      database.close();
    },
  };
}

export function openReadableStore(path: string): DatabaseSync {
  if (!existsSync(path)) throw new Error("Letterboxd archive does not exist: " + path);
  return new DatabaseSync(path, { readOnly: true });
}
