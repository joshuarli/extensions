import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { deflateSync, inflateSync } from "node:zlib";
import type { FilmMetadata } from "../../letterboxd-archive-core/src/model.ts";

export const ARCHIVE_SCHEMA_VERSION = 9;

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
CREATE INDEX IF NOT EXISTS films_imdb ON films(imdb_id) WHERE imdb_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS films_tmdb ON films(tmdb_id, tmdb_type) WHERE tmdb_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS films_year_rating ON films(year, rating DESC);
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
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS film_genres_by_genre ON film_genres(genre_id, film_id);
CREATE TABLE IF NOT EXISTS film_themes (
  film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
  theme_id INTEGER NOT NULL REFERENCES themes(id),
  position INTEGER NOT NULL,
  PRIMARY KEY (film_id, theme_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS film_themes_by_theme ON film_themes(theme_id, film_id);
CREATE TABLE IF NOT EXISTS film_studios (
  film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
  studio_id INTEGER NOT NULL REFERENCES studios(id),
  position INTEGER NOT NULL,
  PRIMARY KEY (film_id, studio_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS film_studios_by_studio ON film_studios(studio_id, film_id);
CREATE TABLE IF NOT EXISTS film_countries (
  film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
  country_id INTEGER NOT NULL REFERENCES countries(id),
  position INTEGER NOT NULL,
  PRIMARY KEY (film_id, country_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS film_countries_by_country ON film_countries(country_id, film_id);
CREATE TABLE IF NOT EXISTS film_languages (
  film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
  language_id INTEGER NOT NULL REFERENCES languages(id),
  position INTEGER NOT NULL,
  is_primary INTEGER NOT NULL CHECK (is_primary IN (0, 1)),
  PRIMARY KEY (film_id, language_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS film_languages_by_language ON film_languages(language_id, film_id);
CREATE TABLE IF NOT EXISTS alternative_titles (
  film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  title TEXT NOT NULL,
  PRIMARY KEY (film_id, position)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS characters (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS cast_members (
  film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
  person_id INTEGER NOT NULL REFERENCES people(id),
  position INTEGER NOT NULL,
  character_id INTEGER REFERENCES characters(id),
  PRIMARY KEY (film_id, position)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS cast_members_person ON cast_members(person_id, film_id, position);
CREATE TABLE IF NOT EXISTS crew_members (
  film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
  role_id INTEGER NOT NULL REFERENCES roles(id),
  person_id INTEGER NOT NULL REFERENCES people(id),
  position INTEGER NOT NULL,
  PRIMARY KEY (film_id, role_id, position)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS crew_members_person ON crew_members(person_id, film_id, role_id, position);
CREATE TABLE IF NOT EXISTS certifications (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS release_notes (
  id INTEGER PRIMARY KEY,
  note TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS releases (
  film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  type_id INTEGER NOT NULL REFERENCES release_types(id),
  country_id INTEGER REFERENCES countries(id),
  certification_id INTEGER REFERENCES certifications(id),
  note_id INTEGER REFERENCES release_notes(id)
);
CREATE INDEX IF NOT EXISTS releases_film ON releases(film_id);
CREATE TABLE IF NOT EXISTS reviews (
  viewing_id INTEGER PRIMARY KEY,
  film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
  author_id INTEGER NOT NULL REFERENCES authors(id),
  rank INTEGER NOT NULL,
  rating_halves INTEGER CHECK (rating_halves BETWEEN 1 AND 10),
  language TEXT,
  spoilers INTEGER NOT NULL CHECK (spoilers IN (0, 1)),
  like_count INTEGER NOT NULL,
  comment_count INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS reviews_film ON reviews(film_id, rank);
CREATE TABLE IF NOT EXISTS review_bodies (
  film_id INTEGER PRIMARY KEY REFERENCES films(id) ON DELETE CASCADE,
  bodies BLOB NOT NULL
);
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
CREATE VIRTUAL TABLE IF NOT EXISTS films_fts USING fts5(
  film_id UNINDEXED,
  title,
  original_title,
  alt_titles
);
`;

export interface StoredReview {
  viewingId: string;
  rank: number;
  authorUsername: string;
  authorDisplayName: string;
  ratingHalves: number | null;
  bodyHtml: string;
  language: string | null;
  containsSpoilers: boolean;
  likeCount: number;
  commentCount: number;
}

export interface StoredArtwork {
  posterUrl: string | null;
  backdropUrl: string | null;
}

export interface StoredRelease {
  date: string;
  type: string;
  country: string | null;
  certification: string | null;
  note: string | null;
}

export interface StoredCastMember {
  position: number;
  personPath: string;
  personName: string;
  character: string | null;
}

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
    "review_bodies",
  ] as const;

const FTS_DDL = `CREATE VIRTUAL TABLE IF NOT EXISTS films_fts USING fts5(
  film_id UNINDEXED,
  title,
  original_title,
  alt_titles
)`;

export interface ArchiveStore {
  saveFilms(films: readonly FilmMetadata[]): void;
  rebuildFts(): void;
  knownReleaseDate(slug: string): string | null;
  knownReleaseDateByHref(href: string): string | null;
  filmCount(): number;
  /** Reviews for a film, in canonical (rank, viewing_id) order, bodies decoded from the block. */
  filmReviews(filmId: number): StoredReview[];
  /** Expanded artwork URLs, or null when the film has no artwork. */
  filmArtwork(filmId: number): StoredArtwork | null;
  /** Release rows with dictionary-encoded fields expanded. */
  filmReleases(filmId: number): StoredRelease[];
  /** Cast rows with character names expanded from the dictionary. */
  filmCast(filmId: number): StoredCastMember[];
  completedYears(): Set<number>;
  recordScan(year: number, month: number, filmCount: number): void;
  scanPosition(year: number): { lastPage: number; lastHref: string } | null;
  saveScanPosition(year: number, lastPage: number, lastHref: string): void;
  clearScanPosition(year: number): void;
  close(): void;
}

/** Bounded LRU: insertion-ordered Map, promoted on hit, evicting oldest. */
class BoundedCache {
  private readonly entries = new Map<string, number>();
  private readonly capacity: number;
  constructor(capacity: number) {
    this.capacity = capacity;
  }

  get(key: string): number | undefined {
    const value = this.entries.get(key);
    if (value !== undefined) {
      this.entries.delete(key);
      this.entries.set(key, value);
    }
    return value;
  }

  set(key: string, value: number): void {
    this.entries.delete(key);
    this.entries.set(key, value);
    if (this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
  }

  clear(): void {
    this.entries.clear();
  }
}

function migrateV4ToV5(database: DatabaseSync): void {
  const castSql = database.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'cast_members'").get() as { sql: string } | undefined;
  if (castSql?.sql.includes("WITHOUT ROWID")) return;
  const countsBefore = new Map<string, number>();
  for (const table of [...CHILD_TABLES, "films", "people", "authors", "roles", "genres", "themes", "studios", "countries", "languages", "release_types", "scans", "scan_positions", "meta"]) {
    try {
      const row = database.prepare("SELECT count(*) AS n FROM " + table).get() as { n: number } | undefined;
      countsBefore.set(table, row?.n ?? 0);
    } catch {
      countsBefore.set(table, 0);
    }
  }
  database.exec("PRAGMA foreign_keys = OFF");
  database.exec("BEGIN IMMEDIATE");
  try {
    // Build v5 relation tables under staging names; films/people/taxonomies
    // are rowid tables with identical DDL, so copy them in place instead.
    database.exec(`
      CREATE TABLE IF NOT EXISTS film_genres_v5 (
        film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
        genre_id INTEGER NOT NULL REFERENCES genres(id),
        position INTEGER NOT NULL,
        PRIMARY KEY (film_id, genre_id)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS film_themes_v5 (
        film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
        theme_id INTEGER NOT NULL REFERENCES themes(id),
        position INTEGER NOT NULL,
        PRIMARY KEY (film_id, theme_id)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS film_studios_v5 (
        film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
        studio_id INTEGER NOT NULL REFERENCES studios(id),
        position INTEGER NOT NULL,
        PRIMARY KEY (film_id, studio_id)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS film_countries_v5 (
        film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
        country_id INTEGER NOT NULL REFERENCES countries(id),
        position INTEGER NOT NULL,
        PRIMARY KEY (film_id, country_id)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS film_languages_v5 (
        film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
        language_id INTEGER NOT NULL REFERENCES languages(id),
        position INTEGER NOT NULL,
        is_primary INTEGER NOT NULL CHECK (is_primary IN (0, 1)),
        PRIMARY KEY (film_id, language_id)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS alternative_titles_v5 (
        film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        title TEXT NOT NULL,
        PRIMARY KEY (film_id, position)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS cast_members_v5 (
        film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
        person_id INTEGER NOT NULL REFERENCES people(id),
        position INTEGER NOT NULL,
        character_name TEXT,
        PRIMARY KEY (film_id, position)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS crew_members_v5 (
        film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
        role_id INTEGER NOT NULL REFERENCES roles(id),
        person_id INTEGER NOT NULL REFERENCES people(id),
        position INTEGER NOT NULL,
        PRIMARY KEY (film_id, role_id, position)
      ) WITHOUT ROWID;
    `);
    for (const table of ["film_genres", "film_themes", "film_studios", "film_countries", "film_languages", "alternative_titles", "cast_members", "crew_members"]) {
      database.exec(`INSERT INTO ${table}_v5 SELECT * FROM ${table} ORDER BY film_id`);
    }
    for (const table of ["film_genres", "film_themes", "film_studios", "film_countries", "film_languages", "alternative_titles", "cast_members", "crew_members"]) {
      database.exec(`DROP TABLE ${table}`);
    }
    for (const table of ["film_genres", "film_themes", "film_studios", "film_countries", "film_languages", "alternative_titles", "cast_members", "crew_members"]) {
      database.exec(`ALTER TABLE ${table}_v5 RENAME TO ${table}`);
    }
    database.exec(`
      CREATE INDEX IF NOT EXISTS cast_members_person ON cast_members(person_id, film_id, position);
      CREATE INDEX IF NOT EXISTS crew_members_person ON crew_members(person_id, film_id, role_id, position);
      CREATE INDEX IF NOT EXISTS film_genres_by_genre ON film_genres(genre_id, film_id);
      CREATE INDEX IF NOT EXISTS film_themes_by_theme ON film_themes(theme_id, film_id);
      CREATE INDEX IF NOT EXISTS film_studios_by_studio ON film_studios(studio_id, film_id);
      CREATE INDEX IF NOT EXISTS film_countries_by_country ON film_countries(country_id, film_id);
      CREATE INDEX IF NOT EXISTS film_languages_by_language ON film_languages(language_id, film_id);
      CREATE INDEX IF NOT EXISTS films_imdb ON films(imdb_id) WHERE imdb_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS films_tmdb ON films(tmdb_id, tmdb_type) WHERE tmdb_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS films_year_rating ON films(year, rating DESC);
      CREATE VIRTUAL TABLE IF NOT EXISTS films_fts USING fts5(
        film_id UNINDEXED,
        title,
        original_title,
        alt_titles
      );
    `);
    database.exec(`
      INSERT INTO films_fts(film_id, title, original_title, alt_titles)
      SELECT f.id, f.title, COALESCE(f.original_title, ''),
        COALESCE((SELECT group_concat(title, ' ') FROM alternative_titles WHERE film_id = f.id), '')
      FROM films f;
    `);
    for (const [table, before] of countsBefore) {
      let after: number;
      try {
        const row = database.prepare("SELECT count(*) AS n FROM " + table).get() as { n: number } | undefined;
        after = row?.n ?? 0;
      } catch {
        after = 0;
      }
      if (after !== before) throw new Error(`Migration changed row count for ${table}: ${before} -> ${after}`);
    }
    database.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run("5");
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  } finally {
    database.exec("PRAGMA foreign_keys = ON");
  }
}

/** Pack review bodies into one deflated, length-prefixed block per film. */
export function packReviewBodies(bodies: readonly string[]): Buffer {
  const parts: Buffer[] = [];
  for (const body of bodies) {
    const bytes = Buffer.from(body, "utf8");
    const length = Buffer.alloc(4);
    length.writeUInt32LE(bytes.length);
    parts.push(length, bytes);
  }
  return deflateSync(Buffer.concat(parts));
}

/**
 * Artwork URLs embed a digit-path derived from the film id, the film slug,
 * and a `?v=` hash. When a URL matches the exact expected template, only
 * the hash needs storing; id and slug are already in the row. Encoding is
 * verified by round-tripping through `expandArtworkUrl` at save time, so
 * any URL that does not match exactly is stored in full.
 */
export function encodeArtworkUrl(url: string | null, filmId: number, slug: string): string | null {
  if (url === null) return null;
  const digitPath = String(filmId).split("").join("/");
  const poster = /^https:\/\/a\.ltrbxd\.com\/resized\/film-poster\/(\d+(?:\/\d+)*)\/(\d+)-(.+)-0-600-0-900-crop\.jpg\?v=([0-9a-f]+)$/u.exec(url);
  if (poster !== null && poster[1] === digitPath && poster[2] === String(filmId) && poster[3] === slug) {
    const encoded = "F:p:" + poster[4];
    return expandArtworkUrl(encoded, filmId, slug) === url ? encoded : url;
  }
  const backdrop = /^https:\/\/a\.ltrbxd\.com\/resized\/alternative-backdrop\/(\d+(?:\/\d+)*)\/tmdb\/(k\d+)-1920-1920-1080-1080-crop-000000\.jpg\?v=([0-9a-f]+)$/u.exec(url);
  if (backdrop !== null && backdrop[1] === digitPath) {
    const encoded = "F:b:" + backdrop[2] + ":" + backdrop[3];
    return expandArtworkUrl(encoded, filmId, slug) === url ? encoded : url;
  }
  return url;
}

export function expandArtworkUrl(stored: string | null, filmId: number, slug: string): string | null {
  if (stored === null || !stored.startsWith("F:")) return stored;
  const parts = stored.split(":");
  const digitPath = String(filmId).split("").join("/");
  if (parts.length === 3 && parts[1] === "p" && parts[2] !== "") {
    return `https://a.ltrbxd.com/resized/film-poster/${digitPath}/${filmId}-${slug}-0-600-0-900-crop.jpg?v=${parts[2]}`;
  }
  if (parts.length === 4 && parts[1] === "b" && parts[2] !== "" && parts[3] !== "") {
    return `https://a.ltrbxd.com/resized/alternative-backdrop/${digitPath}/tmdb/${parts[2]}-1920-1920-1080-1080-crop-000000.jpg?v=${parts[3]}`;
  }
  throw new Error("Corrupt factored artwork URL: " + stored);
}

export function unpackReviewBodies(block: Uint8Array): string[] {
  const bytes = Buffer.from(inflateSync(block));
  const bodies: string[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    if (offset + 4 > bytes.length) throw new Error("Truncated review body block");
    const length = bytes.readUInt32LE(offset);
    offset += 4;
    if (offset + length > bytes.length) throw new Error("Truncated review body in block");
    bodies.push(bytes.subarray(offset, offset + length).toString("utf8"));
    offset += length;
  }
  return bodies;
}

/** v5 -> v6: drop the unsafe UNIQUE imdb/tmdb indexes and rebuild them non-unique. */
function migrateV5ToV6(database: DatabaseSync): void {
  const imdbSql = database.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'films_imdb'").get() as { sql: string } | undefined;
  if (imdbSql === undefined || !imdbSql.sql.includes("UNIQUE")) return;
  database.exec("BEGIN IMMEDIATE");
  try {
    const before = (database.prepare("SELECT count(*) AS n FROM films").get() as { n: number }).n;
    database.exec("DROP INDEX IF EXISTS films_imdb");
    database.exec("DROP INDEX IF EXISTS films_tmdb");
    database.exec("CREATE INDEX IF NOT EXISTS films_imdb ON films(imdb_id) WHERE imdb_id IS NOT NULL");
    database.exec("CREATE INDEX IF NOT EXISTS films_tmdb ON films(tmdb_id, tmdb_type) WHERE tmdb_id IS NOT NULL");
    const after = (database.prepare("SELECT count(*) AS n FROM films").get() as { n: number }).n;
    if (before !== after) throw new Error("v5->v6 migration changed film count: " + before + " -> " + after);
    database.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run("6");
    database.exec("COMMIT");
  } catch (error) {
    try { database.exec("ROLLBACK"); } catch { /* primary error wins */ }
    throw error;
  }
}

/** v6 -> v7: move per-review deflated bodies into one block per film. */
function migrateV6ToV7(database: DatabaseSync): void {
  const hasBody = (database.prepare("PRAGMA table_info(reviews)").all() as Array<{ name: string }>)
    .some((column) => column.name === "body_html");
  if (!hasBody) {
    database.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run("7");
    return;
  }
  database.exec("BEGIN IMMEDIATE");
  try {
    const before = database.prepare("SELECT count(*) AS n FROM reviews").get() as { n: number };
    database.exec(`
      CREATE TABLE IF NOT EXISTS review_bodies (
        film_id INTEGER PRIMARY KEY REFERENCES films(id) ON DELETE CASCADE,
        bodies BLOB NOT NULL
      );
      CREATE TABLE reviews_v7 (
        viewing_id INTEGER PRIMARY KEY,
        film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
        author_id INTEGER NOT NULL REFERENCES authors(id),
        rank INTEGER NOT NULL,
        rating_halves INTEGER CHECK (rating_halves BETWEEN 1 AND 10),
        language TEXT,
        spoilers INTEGER NOT NULL CHECK (spoilers IN (0, 1)),
        like_count INTEGER NOT NULL,
        comment_count INTEGER NOT NULL
      );
    `);
    database.exec(`
      INSERT INTO reviews_v7 (viewing_id, film_id, author_id, rank, rating_halves, language, spoilers, like_count, comment_count)
      SELECT viewing_id, film_id, author_id, rank, rating_halves, language, spoilers, like_count, comment_count
      FROM reviews;
    `);
    // Stream one film at a time in canonical (rank, viewing_id) order so a
    // body never lands on the wrong row, even with duplicate ranks.
    const insertBlock = database.prepare("INSERT INTO review_bodies (film_id, bodies) VALUES (?, ?)");
    let lastFilmId: number | null = null;
    let currentBodies: string[] = [];
    const flush = (): void => {
      if (lastFilmId !== null && currentBodies.length > 0) {
        insertBlock.run(lastFilmId, packReviewBodies(currentBodies));
      }
    };
    let cursor: { film_id: number; rank: number; viewing_id: number } | null = null;
    for (;;) {
      const batch = (cursor === null
        ? database.prepare("SELECT film_id, rank, viewing_id, body_html FROM reviews ORDER BY film_id, rank, viewing_id LIMIT 512").all()
        : database.prepare(
            "SELECT film_id, rank, viewing_id, body_html FROM reviews"
            + " WHERE (film_id, rank, viewing_id) > (?, ?, ?) ORDER BY film_id, rank, viewing_id LIMIT 512",
          ).all(cursor.film_id, cursor.rank, cursor.viewing_id)) as Array<{ film_id: number; rank: number; viewing_id: number; body_html: Uint8Array }>;
      if (batch.length === 0) break;
      for (const row of batch) {
        if (row.film_id !== lastFilmId) {
          flush();
          lastFilmId = row.film_id;
          currentBodies = [];
        }
        currentBodies.push(inflateSync(row.body_html).toString("utf8"));
      }
      cursor = batch[batch.length - 1]!;
      if (batch.length < 512) break;
    }
    flush();
    database.exec("DROP TABLE reviews");
    database.exec("ALTER TABLE reviews_v7 RENAME TO reviews");
    database.exec("CREATE INDEX IF NOT EXISTS reviews_film ON reviews(film_id, rank)");
    const after = database.prepare("SELECT count(*) AS n FROM reviews").get() as { n: number };
    if (before.n !== after.n) throw new Error("v6->v7 migration changed review count: " + before.n + " -> " + after.n);
    database.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run("7");
    database.exec("COMMIT");
  } catch (error) {
    try { database.exec("ROLLBACK"); } catch { /* primary error wins */ }
    throw error;
  }
}

/** v7 -> v8: dictionary-encode cast character names and release certifications. */
function migrateV7ToV8(database: DatabaseSync): void {
  const hasCharacterText = (database.prepare("PRAGMA table_info(cast_members)").all() as Array<{ name: string }>)
    .some((column) => column.name === "character_name");
  if (!hasCharacterText) {
    database.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run("8");
    return;
  }
  database.exec("BEGIN IMMEDIATE");
  try {
    database.exec(`
      CREATE TABLE IF NOT EXISTS characters (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
      CREATE TABLE IF NOT EXISTS certifications (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
      CREATE TABLE IF NOT EXISTS cast_members_v8 (
        film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
        person_id INTEGER NOT NULL REFERENCES people(id),
        position INTEGER NOT NULL,
        character_id INTEGER REFERENCES characters(id),
        PRIMARY KEY (film_id, position)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS releases_v8 (
        film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        type_id INTEGER NOT NULL REFERENCES release_types(id),
        country_id INTEGER REFERENCES countries(id),
        certification_id INTEGER REFERENCES certifications(id),
        note TEXT
      );
    `);
    const characterInsert = database.prepare("INSERT INTO characters (name) VALUES (?) ON CONFLICT(name) DO NOTHING");
    const characterId = new Map<string, number>();
    for (const row of database.prepare("SELECT DISTINCT character_name FROM cast_members WHERE character_name IS NOT NULL").all() as Array<{ character_name: string }>) {
      characterInsert.run(row.character_name);
      characterId.set(row.character_name, Number((database.prepare("SELECT id FROM characters WHERE name = ?").get(row.character_name) as { id: number } | undefined)?.id ?? 0));
    }
    const castInsert = database.prepare("INSERT INTO cast_members_v8 (film_id, person_id, position, character_id) VALUES (?, ?, ?, ?)");
    let castCursor: { film_id: number; position: number } | null = null;
    for (;;) {
      const batch = (castCursor === null
        ? database.prepare("SELECT film_id, person_id, position, character_name FROM cast_members ORDER BY film_id, position LIMIT 512").all()
        : database.prepare("SELECT film_id, person_id, position, character_name FROM cast_members WHERE (film_id, position) > (?, ?) ORDER BY film_id, position LIMIT 512").all(castCursor.film_id, castCursor.position)) as Array<{ film_id: number; person_id: number; position: number; character_name: string | null }>;
      if (batch.length === 0) break;
      for (const row of batch) {
        castInsert.run(row.film_id, row.person_id, row.position, (row.character_name === null ? null : characterId.get(row.character_name)) as number | null);
      }
      castCursor = batch[batch.length - 1]!;
      if (batch.length < 512) break;
    }
    const certificationInsert = database.prepare("INSERT INTO certifications (name) VALUES (?) ON CONFLICT(name) DO NOTHING");
    const certificationId = new Map<string, number>();
    for (const row of database.prepare("SELECT DISTINCT certification FROM releases WHERE certification IS NOT NULL").all() as Array<{ certification: string }>) {
      certificationInsert.run(row.certification);
      certificationId.set(row.certification, Number((database.prepare("SELECT id FROM certifications WHERE name = ?").get(row.certification) as { id: number } | undefined)?.id ?? 0));
    }
    const releaseInsert = database.prepare("INSERT INTO releases_v8 (film_id, date, type_id, country_id, certification_id, note) VALUES (?, ?, ?, ?, ?, ?)");
    // Releases have no surrogate key; paginate by rowid, the physical order.
    let releaseCursor = 0;
    for (;;) {
      const batch = (releaseCursor === 0
        ? database.prepare("SELECT rowid AS rid, film_id, date, type_id, country_id, certification, note FROM releases ORDER BY rowid LIMIT 512").all()
        : database.prepare("SELECT rowid AS rid, film_id, date, type_id, country_id, certification, note FROM releases WHERE rowid > ? ORDER BY rowid LIMIT 512").all(releaseCursor)) as Array<{ rid: number; film_id: number; date: string; type_id: number; country_id: number | null; certification: string | null; note: string | null }>;
      if (batch.length === 0) break;
      for (const row of batch) {
        releaseInsert.run(row.film_id, row.date, row.type_id, row.country_id, (row.certification === null ? null : certificationId.get(row.certification)) as number | null, row.note);
      }
      releaseCursor = batch[batch.length - 1]!.rid;
      if (batch.length < 512) break;
    }
    database.exec("DROP TABLE cast_members");
    database.exec("ALTER TABLE cast_members_v8 RENAME TO cast_members");
    database.exec("CREATE INDEX IF NOT EXISTS cast_members_person ON cast_members(person_id, film_id, position)");
    database.exec("DROP TABLE releases");
    database.exec("ALTER TABLE releases_v8 RENAME TO releases");
    database.exec("CREATE INDEX IF NOT EXISTS releases_film ON releases(film_id)");
    database.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run("8");
    database.exec("COMMIT");
  } catch (error) {
    try { database.exec("ROLLBACK"); } catch { /* primary error wins */ }
    throw error;
  }
}

/** v8 -> v9: dictionary-encode release notes. */
function migrateV8ToV9(database: DatabaseSync): void {
  const hasNoteText = (database.prepare("PRAGMA table_info(releases)").all() as Array<{ name: string }>)
    .some((column) => column.name === "note");
  if (!hasNoteText) {
    database.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run("9");
    return;
  }
  database.exec("BEGIN IMMEDIATE");
  try {
    database.exec(`
      CREATE TABLE IF NOT EXISTS release_notes (id INTEGER PRIMARY KEY, note TEXT NOT NULL UNIQUE);
      CREATE TABLE IF NOT EXISTS releases_v9 (
        film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        type_id INTEGER NOT NULL REFERENCES release_types(id),
        country_id INTEGER REFERENCES countries(id),
        certification_id INTEGER REFERENCES certifications(id),
        note_id INTEGER REFERENCES release_notes(id)
      );
    `);
    const noteInsert = database.prepare("INSERT INTO release_notes (note) VALUES (?) ON CONFLICT(note) DO NOTHING");
    const noteId = new Map<string, number>();
    for (const row of database.prepare("SELECT DISTINCT note FROM releases WHERE note IS NOT NULL").all() as Array<{ note: string }>) {
      noteInsert.run(row.note);
      noteId.set(row.note, Number((database.prepare("SELECT id FROM release_notes WHERE note = ?").get(row.note) as { id: number } | undefined)?.id ?? 0));
    }
    const releaseInsert = database.prepare("INSERT INTO releases_v9 (film_id, date, type_id, country_id, certification_id, note_id) VALUES (?, ?, ?, ?, ?, ?)");
    let releaseCursor = 0;
    for (;;) {
      const batch = (releaseCursor === 0
        ? database.prepare("SELECT rowid AS rid, film_id, date, type_id, country_id, certification_id, note FROM releases ORDER BY rowid LIMIT 512").all()
        : database.prepare("SELECT rowid AS rid, film_id, date, type_id, country_id, certification_id, note FROM releases WHERE rowid > ? ORDER BY rowid LIMIT 512").all(releaseCursor)) as Array<{ rid: number; film_id: number; date: string; type_id: number; country_id: number | null; certification_id: number | null; note: string | null }>;
      if (batch.length === 0) break;
      for (const row of batch) {
        releaseInsert.run(row.film_id, row.date, row.type_id, row.country_id, row.certification_id, (row.note === null ? null : noteId.get(row.note)) as number | null);
      }
      releaseCursor = batch[batch.length - 1]!.rid;
      if (batch.length < 512) break;
    }
    database.exec("DROP TABLE releases");
    database.exec("ALTER TABLE releases_v9 RENAME TO releases");
    database.exec("CREATE INDEX IF NOT EXISTS releases_film ON releases(film_id)");
    database.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run("9");
    database.exec("COMMIT");
  } catch (error) {
    try { database.exec("ROLLBACK"); } catch { /* primary error wins */ }
    throw error;
  }
}

export function openArchiveStore(path: string): ArchiveStore {
  const database = new DatabaseSync(path);
  database.exec("PRAGMA journal_mode = WAL");
  database.exec("PRAGMA foreign_keys = ON");
  database.exec("PRAGMA busy_timeout = 5000");
  database.exec("PRAGMA synchronous = NORMAL");
  database.exec("PRAGMA wal_autocheckpoint = 1000");
  const metaExists = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'").get() !== undefined;
  if (!metaExists) {
    database.exec(SCHEMA);
    database.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', ?)").run(String(ARCHIVE_SCHEMA_VERSION));
  } else {
    const versionRow = database.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string } | undefined;
    if (versionRow === undefined) {
      database.exec(SCHEMA);
      database.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', ?)").run(String(ARCHIVE_SCHEMA_VERSION));
    } else if (versionRow.value !== String(ARCHIVE_SCHEMA_VERSION)) {
      // A stamped version alone never implies completion: each migration
      // checks its own destination shape, so a crash between steps (or a
      // pre-stamped version) resumes safely by running every step again.
      const numericVersion = Number(versionRow.value);
      if (!Number.isInteger(numericVersion) || numericVersion < 4 || numericVersion > ARCHIVE_SCHEMA_VERSION) {
        database.close();
        throw new Error("Letterboxd archive at " + path + " has schema version " + versionRow.value
          + "; this build writes version " + ARCHIVE_SCHEMA_VERSION + ". Move it aside or export what you need first.");
      }
      migrateV4ToV5(database);
      migrateV5ToV6(database);
      migrateV6ToV7(database);
      migrateV7ToV8(database);
      migrateV8ToV9(database);
      database.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run(String(ARCHIVE_SCHEMA_VERSION));
    } else {
      database.exec(SCHEMA);
    }
  }

  const caches = new Map<string, BoundedCache>();
  const cacheFor = (table: string): BoundedCache => {
    let cache = caches.get(table);
    if (cache === undefined) {
      cache = new BoundedCache(1024);
      caches.set(table, cache);
    }
    return cache;
  };

  interface LookupStatements {
    select: ReturnType<DatabaseSync["prepare"]>;
    insert: ReturnType<DatabaseSync["prepare"]>;
  }
  const lookupStatements = new Map<string, LookupStatements>();
  function lookupStatementsFor(table: string): LookupStatements {
    let entry = lookupStatements.get(table);
    if (entry === undefined) {
      const column = table === "release_notes" ? "note" : "name";
      entry = {
        select: database.prepare("SELECT id FROM " + table + " WHERE " + column + " = ?"),
        insert: database.prepare("INSERT INTO " + table + " (" + column + ") VALUES (?)"),
      };
      lookupStatements.set(table, entry);
    }
    return entry;
  }

  function lookup(table: string, name: string): number {
    const cache = cacheFor(table);
    const cached = cache.get(name);
    if (cached !== undefined) return cached;
    const statements = lookupStatementsFor(table);
    const row = statements.select.get(name) as { id: number } | undefined;
    if (row !== undefined) {
      cache.set(name, row.id);
      return row.id;
    }
    const inserted = statements.insert.run(name);
    const id = Number(inserted.lastInsertRowid);
    cache.set(name, id);
    return id;
  }

  const personSelect = database.prepare("SELECT id, name FROM people WHERE path = ?");
  const personInsert = database.prepare("INSERT INTO people (path, name) VALUES (?, ?)");
  const personUpdate = database.prepare("UPDATE people SET name = ? WHERE id = ?");

  function person(pathValue: string, name: string): number {
    const cache = cacheFor("people");
    const cached = cache.get(pathValue);
    if (cached !== undefined) return cached;
    const row = personSelect.get(pathValue) as { id: number; name: string } | undefined;
    if (row !== undefined) {
      if (row.name !== name) personUpdate.run(name, row.id);
      cache.set(pathValue, row.id);
      return row.id;
    }
    const inserted = personInsert.run(pathValue, name);
    const id = Number(inserted.lastInsertRowid);
    cache.set(pathValue, id);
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

  const authorSelect = database.prepare("SELECT id, display_name FROM authors WHERE username = ?");
  const authorInsert = database.prepare("INSERT INTO authors (username, display_name) VALUES (?, ?)");
  const authorUpdate = database.prepare("UPDATE authors SET display_name = ? WHERE id = ?");

  function author(username: string, displayName: string): number {
    const cache = cacheFor("authors");
    const cached = cache.get(username);
    if (cached !== undefined) return cached;
    const row = authorSelect.get(username) as { id: number; display_name: string } | undefined;
    if (row !== undefined) {
      if (row.display_name !== displayName) authorUpdate.run(displayName, row.id);
      cache.set(username, row.id);
      return row.id;
    }
    const inserted = authorInsert.run(username, displayName);
    const id = Number(inserted.lastInsertRowid);
    cache.set(username, id);
    return id;
  }

  const statements = {
    film: database.prepare(`INSERT INTO films (
      id, slug, title, original_title, year, release_date, runtime_minutes, tagline, synopsis,
      poster_url, backdrop_url, imdb_id, tmdb_id, tmdb_type, rating, rating_count, review_count,
      rating_dist_1, rating_dist_2, rating_dist_3, rating_dist_4, rating_dist_5,
      rating_dist_6, rating_dist_7, rating_dist_8, rating_dist_9, rating_dist_10,
      watched_count, listed_count, liked_count, fetched_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      slug = excluded.slug, title = excluded.title, original_title = excluded.original_title,
      year = excluded.year, release_date = excluded.release_date, runtime_minutes = excluded.runtime_minutes,
      tagline = excluded.tagline, synopsis = excluded.synopsis, poster_url = excluded.poster_url,
      backdrop_url = excluded.backdrop_url, imdb_id = excluded.imdb_id, tmdb_id = excluded.tmdb_id,
      tmdb_type = excluded.tmdb_type, rating = excluded.rating, rating_count = excluded.rating_count,
      review_count = excluded.review_count, rating_dist_1 = excluded.rating_dist_1,
      rating_dist_2 = excluded.rating_dist_2, rating_dist_3 = excluded.rating_dist_3,
      rating_dist_4 = excluded.rating_dist_4, rating_dist_5 = excluded.rating_dist_5,
      rating_dist_6 = excluded.rating_dist_6, rating_dist_7 = excluded.rating_dist_7,
      rating_dist_8 = excluded.rating_dist_8, rating_dist_9 = excluded.rating_dist_9,
      rating_dist_10 = excluded.rating_dist_10, watched_count = excluded.watched_count,
      listed_count = excluded.listed_count, liked_count = excluded.liked_count,
      fetched_at = excluded.fetched_at`),
    genre: database.prepare("INSERT INTO film_genres (film_id, genre_id, position) VALUES (?, ?, ?)"),
    theme: database.prepare("INSERT INTO film_themes (film_id, theme_id, position) VALUES (?, ?, ?)"),
    studio: database.prepare("INSERT INTO film_studios (film_id, studio_id, position) VALUES (?, ?, ?)"),
    country: database.prepare("INSERT INTO film_countries (film_id, country_id, position) VALUES (?, ?, ?)"),
    language: database.prepare("INSERT INTO film_languages (film_id, language_id, position, is_primary) VALUES (?, ?, ?, ?)"),
    alternativeTitle: database.prepare("INSERT INTO alternative_titles (film_id, position, title) VALUES (?, ?, ?)"),
    cast: database.prepare("INSERT INTO cast_members (film_id, person_id, position, character_id) VALUES (?, ?, ?, ?)"),
    crew: database.prepare("INSERT INTO crew_members (film_id, role_id, person_id, position) VALUES (?, ?, ?, ?)"),
    release: database.prepare("INSERT INTO releases (film_id, date, type_id, country_id, certification_id, note_id) VALUES (?, ?, ?, ?, ?, ?)"),
    review: database.prepare(`INSERT INTO reviews (
      viewing_id, film_id, author_id, rank, rating_halves, language, spoilers, like_count, comment_count
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    reviewBodies: database.prepare("INSERT INTO review_bodies (film_id, bodies) VALUES (?, ?)"),
    releaseDateBySlug: database.prepare("SELECT release_date FROM films WHERE slug = ?"),
    filmExists: database.prepare("SELECT 1 AS present FROM films WHERE id = ?"),
  };
  const childDeletes = CHILD_TABLES.map((table) => database.prepare("DELETE FROM " + table + " WHERE film_id = ?"));

  function dedupe(values: readonly string[]): string[] {
    return Array.from(new Set(values));
  }

  function saveOne(film: FilmMetadata): void {
    const id = film.ids.letterboxd;
    // New films have no children to replace; skip ten no-op DELETEs per film.
    if (statements.filmExists.get(id) !== undefined) {
      for (const statement of childDeletes) statement.run(id);
    }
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
      encodeArtworkUrl(film.artwork.posterUrl, id, film.ids.slug),
      encodeArtworkUrl(film.artwork.backdropUrl, id, film.ids.slug),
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
    dedupe(film.genres).forEach((name, index) => statements.genre.run(id, lookup("genres", name), index));
    dedupe(film.themes).forEach((name, index) => statements.theme.run(id, lookup("themes", name), index));
    dedupe(film.studios).forEach((name, index) => statements.studio.run(id, lookup("studios", name), index));
    dedupe(film.countries).forEach((name, index) => statements.country.run(id, lookup("countries", name), index));
    dedupe(film.spokenLanguages).forEach((name, index) => {
      statements.language.run(id, lookup("languages", name), index, name === film.primaryLanguage ? 1 : 0);
    });
    if (film.primaryLanguage !== null && !film.spokenLanguages.includes(film.primaryLanguage)) {
      statements.language.run(id, lookup("languages", film.primaryLanguage), -1, 1);
    }
    film.alternativeTitles.forEach((title, index) => statements.alternativeTitle.run(id, index, title));
    film.cast.forEach((member, index) => {
      statements.cast.run(id, person(personPath(member.url), member.name), index, member.character === null ? null : lookup("characters", member.character));
    });
    for (const credit of film.crew) {
      const roleId = lookup("roles", credit.role);
      credit.people.forEach((member, index) => {
        statements.crew.run(id, roleId, person(personPath(member.url), member.name), index);
      });
    }
    for (const release of film.releases) {
      const typeId = lookup("release_types", release.type);
      if (release.countries.length === 0) {
        statements.release.run(id, release.date, typeId, null, null, null);
      }
      for (const country of release.countries) {
        statements.release.run(id, release.date, typeId, lookup("countries", country.name), country.certification === null ? null : lookup("certifications", country.certification), country.note === null ? null : lookup("release_notes", country.note));
      }
    }
    const orderedReviews = [...film.popularReviews].sort((a, b) => (a.rank - b.rank) || (Number(a.viewingId) - Number(b.viewingId)));
    for (const review of orderedReviews) {
      const viewingId = Number(review.viewingId);
      if (!Number.isSafeInteger(viewingId)) throw new Error("Review has a non-numeric viewing id: " + review.viewingId);
      statements.review.run(
        viewingId,
        id,
        author(review.authorUsername, review.authorDisplayName),
        review.rank,
        review.rating === null ? null : Math.round(review.rating * 2),
        review.language,
        review.containsSpoilers ? 1 : 0,
        review.likeCount,
        review.commentCount,
      );
    }
    if (orderedReviews.length > 0) {
      statements.reviewBodies.run(id, packReviewBodies(orderedReviews.map((review) => review.bodyHtml)));
    }
  }

  return {
    rebuildFts() {
      database.exec("DROP TABLE IF EXISTS films_fts");
      database.exec(FTS_DDL);
      database.exec(`
        INSERT INTO films_fts(film_id, title, original_title, alt_titles)
        SELECT f.id, f.title, COALESCE(f.original_title, ''),
          COALESCE((SELECT group_concat(title, ' ') FROM alternative_titles WHERE film_id = f.id), '')
        FROM films f
      `);
    },
    saveFilms(films) {
      if (films.length === 0) return;
      database.exec("BEGIN IMMEDIATE");
      try {
        for (const film of films) saveOne(film);
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        for (const cache of caches.values()) cache.clear();
        throw error;
      }
    },
    knownReleaseDate(slug) {
      const row = statements.releaseDateBySlug.get(slug) as { release_date: string | null } | undefined;
      return row?.release_date ?? null;
    },
    knownReleaseDateByHref(href) {
      const match = /^https:\/\/letterboxd\.com\/film\/([^/]+)\/?$/u.exec(href);
      if (match === null) return null;
      const row = statements.releaseDateBySlug.get(match[1]!) as { release_date: string | null } | undefined;
      return row?.release_date ?? null;
    },
    filmCount() {
      const row = database.prepare("SELECT count(*) AS count FROM films").get() as { count: number };
      return row.count;
    },
    filmReviews(filmId: number) {
      const rows = database.prepare(`
        SELECT r.viewing_id, r.rank, a.username, a.display_name, r.rating_halves,
          r.language, r.spoilers, r.like_count, r.comment_count
        FROM reviews r JOIN authors a ON a.id = r.author_id
        WHERE r.film_id = ? ORDER BY r.rank, r.viewing_id
      `).all(filmId) as Array<{
        viewing_id: number; rank: number; username: string; display_name: string;
        rating_halves: number | null; language: string | null; spoilers: number;
        like_count: number; comment_count: number;
      }>;
      if (rows.length === 0) return [];
      const blockRow = database.prepare("SELECT bodies FROM review_bodies WHERE film_id = ?").get(filmId) as { bodies: Uint8Array } | undefined;
      if (blockRow === undefined) throw new Error("Film " + filmId + " has reviews but no body block");
      const bodies = unpackReviewBodies(blockRow.bodies);
      if (bodies.length !== rows.length) {
        throw new Error("Review body block for film " + filmId + " holds " + bodies.length + " bodies for " + rows.length + " review rows");
      }
      return rows.map((row, index) => ({
        viewingId: String(row.viewing_id),
        rank: row.rank,
        authorUsername: row.username,
        authorDisplayName: row.display_name,
        ratingHalves: row.rating_halves,
        bodyHtml: bodies[index]!,
        language: row.language,
        containsSpoilers: row.spoilers !== 0,
        likeCount: row.like_count,
        commentCount: row.comment_count,
      }));
    },
    filmArtwork(filmId: number) {
      const row = database.prepare("SELECT id, slug, poster_url, backdrop_url FROM films WHERE id = ?").get(filmId) as
        { id: number; slug: string; poster_url: string | null; backdrop_url: string | null } | undefined;
      if (row === undefined) return null;
      return {
        posterUrl: expandArtworkUrl(row.poster_url, row.id, row.slug),
        backdropUrl: expandArtworkUrl(row.backdrop_url, row.id, row.slug),
      };
    },
    filmReleases(filmId: number) {
      return database.prepare(`
        SELECT r.date, t.name AS type, c.name AS country, cert.name AS certification, n.note AS note
        FROM releases r
        JOIN release_types t ON t.id = r.type_id
        LEFT JOIN countries c ON c.id = r.country_id
        LEFT JOIN certifications cert ON cert.id = r.certification_id
        LEFT JOIN release_notes n ON n.id = r.note_id
        WHERE r.film_id = ? ORDER BY r.date, c.name
      `).all(filmId) as unknown as StoredRelease[];
    },
    filmCast(filmId: number) {
      return database.prepare(`
        SELECT cm.position, p.path AS personPath, p.name AS personName, ch.name AS character
        FROM cast_members cm
        JOIN people p ON p.id = cm.person_id
        LEFT JOIN characters ch ON ch.id = cm.character_id
        WHERE cm.film_id = ? ORDER BY cm.position
      `).all(filmId) as unknown as StoredCastMember[];
    },
    completedYears() {
      const rows = database.prepare("SELECT year FROM scans WHERE month = 0").all() as { year: number }[];
      return new Set(rows.map((row) => row.year));
    },
    recordScan(year, month, filmCount) {
      database.prepare("INSERT INTO scans (year, month, finished_at, film_count) VALUES (?, ?, ?, ?)"
        + " ON CONFLICT(year, month) DO UPDATE SET finished_at = excluded.finished_at, film_count = excluded.film_count")
        .run(year, month, Math.floor(Date.now() / 1000), filmCount);
    },
    scanPosition(year) {
      const row = database.prepare("SELECT last_page, last_href FROM scan_positions WHERE year = ?").get(year) as { last_page: number; last_href: string } | undefined;
      return row === undefined ? null : { lastPage: row.last_page, lastHref: row.last_href };
    },
    saveScanPosition(year, lastPage, lastHref) {
      database.prepare("INSERT INTO scan_positions (year, last_page, last_href) VALUES (?, ?, ?)"
        + " ON CONFLICT(year) DO UPDATE SET last_page = excluded.last_page, last_href = excluded.last_href")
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
