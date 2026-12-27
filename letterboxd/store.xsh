##! The SQLite archive, schema version 9, and its migrations.

use model
use operations

## An open archive database.
export type Store = {db: SqliteDb, path: Path}

const ARCHIVE_SCHEMA_VERSION = 9
const CHILD_TABLES = ["film_genres", "film_themes", "film_studios", "film_countries", "film_languages", "alternative_titles", "cast_members", "crew_members", "releases", "reviews", "review_bodies"]
const RELATION_TABLES = ["film_genres", "film_themes", "film_studios", "film_countries", "film_languages", "alternative_titles", "cast_members", "crew_members"]
const COUNTED_V4_TABLES = ["film_genres", "film_themes", "film_studios", "film_countries", "film_languages", "alternative_titles", "cast_members", "crew_members", "releases", "reviews", "review_bodies", "films", "people", "authors", "roles", "genres", "themes", "studios", "countries", "languages", "release_types", "scans", "scan_positions", "meta"]
const FTS_DDL = "CREATE VIRTUAL TABLE IF NOT EXISTS films_fts USING fts5(film_id UNINDEXED, title, original_title, alt_titles)"

const SCHEMA_TEXT = """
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
"""

## The archive database path under an archive root.
export pure archive_database_path(root: Path) -> Path { root / "letterboxd.sqlite" }

proc apply_schema(db: SqliteDb) -> Result[Unit, Error] {
  for statement in SCHEMA_TEXT.split(";") {
    let trimmed = statement.trim()
    continue if trimmed == ""
    let _ = db.execute(trimmed)?
  }
  Ok(())
}

proc zlib_pack(data: Bytes) -> Result[Bytes, Error] {
  tempdir dir {
    (dir / "raw").write(data)
    compression.transform(dir / "raw", dir / "packed", format: "zlib", level: 6)?
    (dir / "packed").read_bytes()?
  }
}

proc zlib_unpack(data: Bytes) -> Result[Bytes, Error] {
  tempdir dir {
    (dir / "packed").write(data)
    compression.transform(dir / "packed", dir / "raw", format: "zlib", decode: true)?
    (dir / "raw").read_bytes()?
  }
}

## Pack review bodies into one deflated, length-prefixed block per film.
export proc pack_review_bodies(bodies: List[Str]) -> Result[Bytes, Error] {
  var parts: List[Bytes] = []
  for body in bodies {
    let raw = bytes.from_text(body)
    parts += [bytes.pack_le(raw.len(), 4)?, raw]
  }
  zlib_pack(bytes.concat(parts))
}

## Decode one deflated, length-prefixed review body block.
export proc unpack_review_bodies(block: Bytes) -> Result[List[Str], Error] {
  let inflated = zlib_unpack(block)?
  var bodies: List[Str] = []
  var offset = 0
  while offset < inflated.len() {
    fail "Truncated review body block" if offset + 4 > inflated.len()
    let length = bytes.unpack_le(inflated, 4, offset)?
    offset += 4
    fail "Truncated review body in block" if offset + length > inflated.len()
    bodies += [inflated.slice(offset, length).decode_lossy()]
    offset += length
  }
  bodies
}

pure digit_path(film_id: Int) -> Str {
  let digits = f"{film_id}"
  [chr for chr in digits].join("/")
}

## Factor a template artwork URL into a short stored form.
export proc encode_artwork_url(url: Str?, film_id: Int, slug: Str) -> Result[Str?, Error] {
  guard url != null else { return null }
  let value = url ?? ""
  let path = digit_path(film_id)
  let poster = rx"^https://a\.ltrbxd\.com/resized/film-poster/([0-9]+(?:/[0-9]+)*)/([0-9]+)-(.+)-0-600-0-900-crop\.jpg\?v=([0-9a-f]+)$".captures(value)
  if poster.len() >= 5 and poster[1] == path and poster[2] == f"{film_id}" and poster[3] == slug {
    let encoded = f"F:p:{poster[4]}"
    if expand_artwork_url(encoded, film_id, slug)? == value { return encoded }
    return value
  }
  let backdrop = rx"^https://a\.ltrbxd\.com/resized/alternative-backdrop/([0-9]+(?:/[0-9]+)*)/tmdb/(k[0-9]+)-1920-1920-1080-1080-crop-000000\.jpg\?v=([0-9a-f]+)$".captures(value)
  if backdrop.len() >= 4 and backdrop[1] == path {
    let encoded = f"F:b:{backdrop[2]}:{backdrop[3]}"
    if expand_artwork_url(encoded, film_id, slug)? == value { return encoded }
    return value
  }
  value
}

## Expand a factored artwork URL back to its full form.
export proc expand_artwork_url(stored: Str?, film_id: Int, slug: Str) -> Result[Str?, Error] {
  guard stored != null else { return null }
  if !stored.starts_with("F:") { return stored }
  let value = stored ?? ""
  let parts = value.split(":")
  let path = digit_path(film_id)
  if parts.len() == 3 and parts[1] == "p" and parts[2] != "" {
    return f"https://a.ltrbxd.com/resized/film-poster/{path}/{film_id}-{slug}-0-600-0-900-crop.jpg?v={parts[2]}"
  }
  if parts.len() == 4 and parts[1] == "b" and parts[2] != "" and parts[3] != "" {
    return f"https://a.ltrbxd.com/resized/alternative-backdrop/{path}/tmdb/{parts[2]}-1920-1920-1080-1080-crop-000000.jpg?v={parts[3]}"
  }
  fail f"Corrupt factored artwork URL: {value}"
}

## A SQLite parameter from a checked value.
export pure parameter(value: Any) -> Union[Int, Float, Str, Bytes, Bool]? {
  value.require(Union[Int, Float, Str, Bytes, Bool]?) ?? null
}

pure cell_str(cell: Any) -> Str? {
  match cell.require(Str) {
    Ok(value) => value
    Err(_) => null
  }
}

pure cell_int(cell: Any) -> Int? {
  match cell.require(Int) {
    Ok(value) => value
    Err(_) => null
  }
}

pure table_has_column(columns: List[Str], name: Str) -> Bool { name in columns }

proc table_columns(db: SqliteDb, table: Str) -> Result[List[Str], Error] {
  let rows = db.query(f"PRAGMA table_info({table})")?.rows
  var names: List[Str] = []
  for row in rows {
    match row[1].require(Str) {
      Ok(name) => names += [name]
      Err(_) => ()
    }
  }
  names
}

proc table_sql(db: SqliteDb, name: Str) -> Result[Str?, Error] {
  let rows = db.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", [name])?.rows
  if rows.is_empty() { return null }
  rows[0][0].require(Str)
}

proc index_sql(db: SqliteDb, name: Str) -> Result[Str?, Error] {
  let rows = db.query("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?", [name])?.rows
  if rows.is_empty() { return null }
  rows[0][0].require(Str)
}

proc count_table(db: SqliteDb, table: Str) -> Int {
  match db.query(f"SELECT count(*) AS n FROM {table}") {
    Ok(result) => {
      if result.rows.is_empty() { 0 } else { match result.rows[0][0].require(Int) { Ok(value) => value, Err(_) => 0 } }
    }
    Err(_) => 0
  }
}

proc count_table_strict(db: SqliteDb, table: Str) -> Result[Int, Error] {
  let result = db.query(f"SELECT count(*) AS n FROM {table}")?
  result.rows[0][0].require(Int)
}

pure v4_v5_staging_tables() -> List[Str] {
  [
    "CREATE TABLE IF NOT EXISTS film_genres_v5 (film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, genre_id INTEGER NOT NULL REFERENCES genres(id), position INTEGER NOT NULL, PRIMARY KEY (film_id, genre_id)) WITHOUT ROWID",
    "CREATE TABLE IF NOT EXISTS film_themes_v5 (film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, theme_id INTEGER NOT NULL REFERENCES themes(id), position INTEGER NOT NULL, PRIMARY KEY (film_id, theme_id)) WITHOUT ROWID",
    "CREATE TABLE IF NOT EXISTS film_studios_v5 (film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, studio_id INTEGER NOT NULL REFERENCES studios(id), position INTEGER NOT NULL, PRIMARY KEY (film_id, studio_id)) WITHOUT ROWID",
    "CREATE TABLE IF NOT EXISTS film_countries_v5 (film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, country_id INTEGER NOT NULL REFERENCES countries(id), position INTEGER NOT NULL, PRIMARY KEY (film_id, country_id)) WITHOUT ROWID",
    "CREATE TABLE IF NOT EXISTS film_languages_v5 (film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, language_id INTEGER NOT NULL REFERENCES languages(id), position INTEGER NOT NULL, is_primary INTEGER NOT NULL CHECK (is_primary IN (0, 1)), PRIMARY KEY (film_id, language_id)) WITHOUT ROWID",
    "CREATE TABLE IF NOT EXISTS alternative_titles_v5 (film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, position INTEGER NOT NULL, title TEXT NOT NULL, PRIMARY KEY (film_id, position)) WITHOUT ROWID",
    "CREATE TABLE IF NOT EXISTS cast_members_v5 (film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, person_id INTEGER NOT NULL REFERENCES people(id), position INTEGER NOT NULL, character_name TEXT, PRIMARY KEY (film_id, position)) WITHOUT ROWID",
    "CREATE TABLE IF NOT EXISTS crew_members_v5 (film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, role_id INTEGER NOT NULL REFERENCES roles(id), person_id INTEGER NOT NULL REFERENCES people(id), position INTEGER NOT NULL, PRIMARY KEY (film_id, role_id, position)) WITHOUT ROWID",
  ]
}

proc migrate_v4_v5(db: SqliteDb) -> Result[Unit, Error] {
  let cast_sql = table_sql(db, "cast_members")?
  if cast_sql != null and "WITHOUT ROWID" in (cast_sql ?? "") { return Ok(()) }
  var counts_before: Map[Int] = {}
  for table in COUNTED_V4_TABLES {
    counts_before = counts_before.set(table, count_table(db, table))
  }
  let _ = db.execute("PRAGMA foreign_keys = OFF")?
  let _ = db.begin(.Immediate)?
  let outcome = try {
    for sql in v4_v5_staging_tables() { let _ = db.execute(sql)? }
    for table in RELATION_TABLES {
      let _ = db.execute(f"INSERT INTO {table}_v5 SELECT * FROM {table} ORDER BY film_id")?
    }
    for table in RELATION_TABLES { let _ = db.execute(f"DROP TABLE {table}")? }
    for table in RELATION_TABLES { let _ = db.execute(f"ALTER TABLE {table}_v5 RENAME TO {table}")? }
    let _ = db.execute("CREATE INDEX IF NOT EXISTS cast_members_person ON cast_members(person_id, film_id, position)")?
    let _ = db.execute("CREATE INDEX IF NOT EXISTS crew_members_person ON crew_members(person_id, film_id, role_id, position)")?
    let _ = db.execute("CREATE INDEX IF NOT EXISTS film_genres_by_genre ON film_genres(genre_id, film_id)")?
    let _ = db.execute("CREATE INDEX IF NOT EXISTS film_themes_by_theme ON film_themes(theme_id, film_id)")?
    let _ = db.execute("CREATE INDEX IF NOT EXISTS film_studios_by_studio ON film_studios(studio_id, film_id)")?
    let _ = db.execute("CREATE INDEX IF NOT EXISTS film_countries_by_country ON film_countries(country_id, film_id)")?
    let _ = db.execute("CREATE INDEX IF NOT EXISTS film_languages_by_language ON film_languages(language_id, film_id)")?
    let _ = db.execute("CREATE INDEX IF NOT EXISTS films_imdb ON films(imdb_id) WHERE imdb_id IS NOT NULL")?
    let _ = db.execute("CREATE INDEX IF NOT EXISTS films_tmdb ON films(tmdb_id, tmdb_type) WHERE tmdb_id IS NOT NULL")?
    let _ = db.execute("CREATE INDEX IF NOT EXISTS films_year_rating ON films(year, rating DESC)")?
    let _ = db.execute(FTS_DDL)?
    let _ = db.execute("INSERT INTO films_fts(film_id, title, original_title, alt_titles) SELECT f.id, f.title, COALESCE(f.original_title, ''), COALESCE((SELECT group_concat(title, ' ') FROM alternative_titles WHERE film_id = f.id), '') FROM films f")?
    for {key: table, value: before} in counts_before {
      let after = count_table(db, table)
      fail f"Migration changed row count for {table}: {before} -> {after}" if after != before
    }
    let _ = db.execute("UPDATE meta SET value = ? WHERE key = 'schema_version'", ["5"])?
    let _ = db.commit()?
    ()
  }
  let _ = db.execute("PRAGMA foreign_keys = ON")
  match outcome {
    Ok(_) => Ok(())
    Err(e) => {
      let _ = db.rollback()
      Err(e)
    }
  }
}

proc migrate_v5_v6(db: SqliteDb) -> Result[Unit, Error] {
  let imdb_sql = index_sql(db, "films_imdb")?
  if imdb_sql == null or !("UNIQUE" in (imdb_sql ?? "")) { return Ok(()) }
  let _ = db.begin(.Immediate)?
  let outcome = try {
    let before = count_table_strict(db, "films")?
    let _ = db.execute("DROP INDEX IF EXISTS films_imdb")?
    let _ = db.execute("DROP INDEX IF EXISTS films_tmdb")?
    let _ = db.execute("CREATE INDEX IF NOT EXISTS films_imdb ON films(imdb_id) WHERE imdb_id IS NOT NULL")?
    let _ = db.execute("CREATE INDEX IF NOT EXISTS films_tmdb ON films(tmdb_id, tmdb_type) WHERE tmdb_id IS NOT NULL")?
    let after = count_table_strict(db, "films")?
    fail f"v5->v6 migration changed film count: {before} -> {after}" if before != after
    let _ = db.execute("UPDATE meta SET value = ? WHERE key = 'schema_version'", ["6"])?
    let _ = db.commit()?
    ()
  }
  match outcome {
    Ok(_) => Ok(())
    Err(e) => {
      let _ = db.rollback()
      Err(e)
    }
  }
}

proc inflate_review_body(data: Bytes) -> Result[Str, Error] {
  let raw = zlib_unpack(data)?
  Ok(raw.decode_lossy())
}

proc migrate_v6_v7(db: SqliteDb) -> Result[Unit, Error] {
  let columns = table_columns(db, "reviews")?
  if !table_has_column(columns, "body_html") {
    let _ = db.execute("UPDATE meta SET value = ? WHERE key = 'schema_version'", ["7"])?
    return Ok(())
  }
  let _ = db.begin(.Immediate)?
  let outcome = try {
    let before = count_table_strict(db, "reviews")?
    let _ = db.execute("CREATE TABLE IF NOT EXISTS review_bodies (film_id INTEGER PRIMARY KEY REFERENCES films(id) ON DELETE CASCADE, bodies BLOB NOT NULL)")?
    let _ = db.execute("CREATE TABLE reviews_v7 (viewing_id INTEGER PRIMARY KEY, film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, author_id INTEGER NOT NULL REFERENCES authors(id), rank INTEGER NOT NULL, rating_halves INTEGER CHECK (rating_halves BETWEEN 1 AND 10), language TEXT, spoilers INTEGER NOT NULL CHECK (spoilers IN (0, 1)), like_count INTEGER NOT NULL, comment_count INTEGER NOT NULL)")?
    let _ = db.execute("INSERT INTO reviews_v7 (viewing_id, film_id, author_id, rank, rating_halves, language, spoilers, like_count, comment_count) SELECT viewing_id, film_id, author_id, rank, rating_halves, language, spoilers, like_count, comment_count FROM reviews")?
    var has_cursor = false
    var cursor_film = 0
    var cursor_rank = 0
    var cursor_viewing = 0
    var last_film: Int? = null
    var current_bodies: List[Str] = []
    while true {
      let batch = if !has_cursor {
        db.query("SELECT film_id, rank, viewing_id, body_html FROM reviews ORDER BY film_id, rank, viewing_id LIMIT 512")?.rows
      } else {
        db.query("SELECT film_id, rank, viewing_id, body_html FROM reviews WHERE (film_id, rank, viewing_id) > (?, ?, ?) ORDER BY film_id, rank, viewing_id LIMIT 512", [cursor_film, cursor_rank, cursor_viewing])?.rows
      }
      break when batch.is_empty()
      for row in batch {
        let film_id = row[0].require(Int)?
        let rank = row[1].require(Int)?
        let viewing = row[2].require(Int)?
        let body = row[3].require(Bytes)?
        if last_film == null or film_id != (last_film ?? -1) {
          if last_film != null and current_bodies.len() > 0 {
            let packed = pack_review_bodies(current_bodies)?
            let _ = db.execute("INSERT INTO review_bodies (film_id, bodies) VALUES (?, ?)", [parameter(last_film), packed])?
          }
          last_film = film_id
          current_bodies = []
        }
        current_bodies += [inflate_review_body(body)?]
        cursor_film = film_id
        cursor_rank = rank
        cursor_viewing = viewing
        has_cursor = true
      }
      break when batch.len() < 512
    }
    if last_film != null and current_bodies.len() > 0 {
      let packed = pack_review_bodies(current_bodies)?
      let _ = db.execute("INSERT INTO review_bodies (film_id, bodies) VALUES (?, ?)", [parameter(last_film), packed])?
    }
    let _ = db.execute("DROP TABLE reviews")?
    let _ = db.execute("ALTER TABLE reviews_v7 RENAME TO reviews")?
    let _ = db.execute("CREATE INDEX IF NOT EXISTS reviews_film ON reviews(film_id, rank)")?
    let after = count_table_strict(db, "reviews")?
    fail f"v6->v7 migration changed review count: {before} -> {after}" if before != after
    let _ = db.execute("UPDATE meta SET value = ? WHERE key = 'schema_version'", ["7"])?
    let _ = db.commit()?
    ()
  }
  match outcome {
    Ok(_) => Ok(())
    Err(e) => {
      let _ = db.rollback()
      Err(e)
    }
  }
}

proc migrate_v7_v8(db: SqliteDb) -> Result[Unit, Error] {
  let columns = table_columns(db, "cast_members")?
  if !table_has_column(columns, "character_name") {
    let _ = db.execute("UPDATE meta SET value = ? WHERE key = 'schema_version'", ["8"])?
    return Ok(())
  }
  let _ = db.begin(.Immediate)?
  let outcome = try {
    let _ = db.execute("CREATE TABLE IF NOT EXISTS characters (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE)")?
    let _ = db.execute("CREATE TABLE IF NOT EXISTS certifications (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE)")?
    let _ = db.execute("CREATE TABLE IF NOT EXISTS cast_members_v8 (film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, person_id INTEGER NOT NULL REFERENCES people(id), position INTEGER NOT NULL, character_id INTEGER REFERENCES characters(id), PRIMARY KEY (film_id, position)) WITHOUT ROWID")?
    let _ = db.execute("CREATE TABLE IF NOT EXISTS releases_v8 (film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, date TEXT NOT NULL, type_id INTEGER NOT NULL REFERENCES release_types(id), country_id INTEGER REFERENCES countries(id), certification_id INTEGER REFERENCES certifications(id), note TEXT)")?
    let _ = db.execute("INSERT OR IGNORE INTO characters (name) SELECT DISTINCT character_name FROM cast_members WHERE character_name IS NOT NULL")?
    let _ = db.execute("INSERT INTO cast_members_v8 (film_id, person_id, position, character_id) SELECT cm.film_id, cm.person_id, cm.position, ch.id FROM cast_members cm LEFT JOIN characters ch ON ch.name = cm.character_name ORDER BY cm.film_id, cm.position")?
    let _ = db.execute("INSERT OR IGNORE INTO certifications (name) SELECT DISTINCT certification FROM releases WHERE certification IS NOT NULL")?
    let _ = db.execute("INSERT INTO releases_v8 (film_id, date, type_id, country_id, certification_id, note) SELECT r.film_id, r.date, r.type_id, r.country_id, cert.id, r.note FROM releases r LEFT JOIN certifications cert ON cert.name = r.certification")?
    let _ = db.execute("DROP TABLE cast_members")?
    let _ = db.execute("ALTER TABLE cast_members_v8 RENAME TO cast_members")?
    let _ = db.execute("CREATE INDEX IF NOT EXISTS cast_members_person ON cast_members(person_id, film_id, position)")?
    let _ = db.execute("DROP TABLE releases")?
    let _ = db.execute("ALTER TABLE releases_v8 RENAME TO releases")?
    let _ = db.execute("CREATE INDEX IF NOT EXISTS releases_film ON releases(film_id)")?
    let _ = db.execute("UPDATE meta SET value = ? WHERE key = 'schema_version'", ["8"])?
    let _ = db.commit()?
    ()
  }
  match outcome {
    Ok(_) => Ok(())
    Err(e) => {
      let _ = db.rollback()
      Err(e)
    }
  }
}

proc migrate_v8_v9(db: SqliteDb) -> Result[Unit, Error] {
  let columns = table_columns(db, "releases")?
  if !table_has_column(columns, "note") {
    let _ = db.execute("UPDATE meta SET value = ? WHERE key = 'schema_version'", ["9"])?
    return Ok(())
  }
  let _ = db.begin(.Immediate)?
  let outcome = try {
    let _ = db.execute("CREATE TABLE IF NOT EXISTS release_notes (id INTEGER PRIMARY KEY, note TEXT NOT NULL UNIQUE)")?
    let _ = db.execute("CREATE TABLE IF NOT EXISTS releases_v9 (film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, date TEXT NOT NULL, type_id INTEGER NOT NULL REFERENCES release_types(id), country_id INTEGER REFERENCES countries(id), certification_id INTEGER REFERENCES certifications(id), note_id INTEGER REFERENCES release_notes(id))")?
    let _ = db.execute("INSERT OR IGNORE INTO release_notes (note) SELECT DISTINCT note FROM releases WHERE note IS NOT NULL")?
    let _ = db.execute("INSERT INTO releases_v9 (film_id, date, type_id, country_id, certification_id, note_id) SELECT r.film_id, r.date, r.type_id, r.country_id, r.certification_id, n.id FROM releases r LEFT JOIN release_notes n ON n.note = r.note")?
    let _ = db.execute("DROP TABLE releases")?
    let _ = db.execute("ALTER TABLE releases_v9 RENAME TO releases")?
    let _ = db.execute("CREATE INDEX IF NOT EXISTS releases_film ON releases(film_id)")?
    let _ = db.execute("UPDATE meta SET value = ? WHERE key = 'schema_version'", ["9"])?
    let _ = db.commit()?
    ()
  }
  match outcome {
    Ok(_) => Ok(())
    Err(e) => {
      let _ = db.rollback()
      Err(e)
    }
  }
}

proc schema_invariants_hold(db: SqliteDb) -> Result[Bool, Error] {
  let outcome = try {
    let cast_sql = table_sql(db, "cast_members")?
    let review_bodies = table_sql(db, "review_bodies")?
    let review_columns = table_columns(db, "reviews")?
    let cast_columns = table_columns(db, "cast_members")?
    let release_columns = table_columns(db, "releases")?
    let characters = table_sql(db, "characters")?
    let certifications = table_sql(db, "certifications")?
    let release_notes = table_sql(db, "release_notes")?
    let films_fts = table_sql(db, "films_fts")?
    let imdb_index = index_sql(db, "films_imdb")?
    let tmdb_index = index_sql(db, "films_tmdb")?
    cast_sql != null and "WITHOUT ROWID" in (cast_sql ?? "")
      and review_bodies != null
      and !table_has_column(review_columns, "body_html")
      and !table_has_column(cast_columns, "character_name")
      and table_has_column(cast_columns, "character_id")
      and !table_has_column(release_columns, "certification")
      and table_has_column(release_columns, "certification_id")
      and !table_has_column(release_columns, "note")
      and table_has_column(release_columns, "note_id")
      and characters != null
      and certifications != null
      and release_notes != null
      and films_fts != null
      and !("UNIQUE" in (imdb_index ?? ""))
      and !("UNIQUE" in (tmdb_index ?? ""))
  }
  match outcome {
    Ok(value) => Ok(value)
    Err(_) => Ok(false)
  }
}

proc discard_month_scan_positions(db: SqliteDb) -> Result[Unit, Error] {
  let marker = db.query("SELECT 1 FROM meta WHERE key = 'scan_positions_scope'")?.rows
  if !marker.is_empty() { return Ok(()) }
  let _ = db.begin(.Immediate)?
  let outcome = try {
    let _ = db.execute("DELETE FROM scans WHERE month = 0 AND EXISTS (SELECT 1 FROM scans AS month_scan WHERE month_scan.year = scans.year AND month_scan.month > 0 AND month_scan.finished_at <= scans.finished_at)")?
    let _ = db.execute("DELETE FROM scan_positions WHERE year NOT IN (SELECT year FROM scans WHERE month = 0)")?
    let _ = db.execute("INSERT INTO meta (key, value) VALUES ('scan_positions_scope', 'year')")?
    let _ = db.commit()?
    ()
  }
  match outcome {
    Ok(_) => Ok(())
    Err(e) => {
      let _ = db.rollback()
      Err(e)
    }
  }
}

proc migrate_steps(db: SqliteDb) -> Result[Unit, Error] {
  migrate_v4_v5(db)?
  migrate_v5_v6(db)?
  migrate_v6_v7(db)?
  migrate_v7_v8(db)?
  migrate_v8_v9(db)?
  Ok(())
}

## Open or migrate an archive database.
export proc open(path: Path) -> Result[Store, Error] {
  let db = sqlite.open(path)?
  let _ = db.query("PRAGMA journal_mode = WAL")?
  let _ = db.execute("PRAGMA foreign_keys = ON")?
  let _ = db.query("PRAGMA busy_timeout = 5000")?
  let _ = db.execute("PRAGMA synchronous = NORMAL")?
  let _ = db.query("PRAGMA wal_autocheckpoint = 1000")?
  let meta_exists = !db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'")?.rows.is_empty()
  if !meta_exists {
    apply_schema(db)?
    let _ = db.execute("INSERT INTO meta (key, value) VALUES ('schema_version', ?)", ["9"])?
  } else {
    let version_rows = db.query("SELECT value FROM meta WHERE key = 'schema_version'")?.rows
    if version_rows.is_empty() {
      apply_schema(db)?
      let _ = db.execute("INSERT INTO meta (key, value) VALUES ('schema_version', ?)", ["9"])?
    } else {
      let version = version_rows[0][0].require(Str)?
      if version != "9" {
        let numeric = version.parse_int() ?? -1
        if numeric < 4 or numeric > 9 {
          let _ = db.close()
          fail f"Letterboxd archive at {path.display()} has schema version {version}; this build writes version 9. Move it aside or export what you need first."
        }
        migrate_steps(db)?
        let _ = db.execute("UPDATE meta SET value = ? WHERE key = 'schema_version'", ["9"])?
      } else {
        if !schema_invariants_hold(db)? {
          migrate_steps(db)?
          let _ = db.execute("UPDATE meta SET value = ? WHERE key = 'schema_version'", ["9"])?
        }
        apply_schema(db)?
      }
    }
  }
  discard_month_scan_positions(db)?
  Ok(Store(db:, path:))
}

proc lookup(db: SqliteDb, table: Str, name: Str) -> Result[Int, Error] {
  let column = if table == "release_notes" { "note" } else { "name" }
  let found = sqlite.rows(db, f"SELECT id FROM {table} WHERE {column} = ?", [name])?
  if found.len() > 0 { return found[0]["id"].require(Int)? }
  let _ = db.execute(f"INSERT INTO {table} ({column}) VALUES (?)", [name])?
  let row = sqlite.rows(db, "SELECT last_insert_rowid() AS id")?
  row[0]["id"].require(Int)?
}

proc person_id(db: SqliteDb, path_value: Str, name: Str) -> Result[Int, Error] {
  let found = sqlite.rows(db, "SELECT id, name FROM people WHERE path = ?", [path_value])?
  if found.len() > 0 {
    let id = found[0]["id"].require(Int)?
    let old_name = found[0]["name"].require(Str)?
    if old_name != name { let _ = db.execute("UPDATE people SET name = ? WHERE id = ?", [name, id])? }
    return id
  }
  let _ = db.execute("INSERT INTO people (path, name) VALUES (?, ?)", [path_value, name])?
  let row = sqlite.rows(db, "SELECT last_insert_rowid() AS id")?
  row[0]["id"].require(Int)?
}

proc author_id(db: SqliteDb, username: Str, display_name: Str) -> Result[Int, Error] {
  let found = sqlite.rows(db, "SELECT id, display_name FROM authors WHERE username = ?", [username])?
  if found.len() > 0 {
    let id = found[0]["id"].require(Int)?
    let old_name = found[0]["display_name"].require(Str)?
    if old_name != display_name { let _ = db.execute("UPDATE authors SET display_name = ? WHERE id = ?", [display_name, id])? }
    return id
  }
  let _ = db.execute("INSERT INTO authors (username, display_name) VALUES (?, ?)", [username, display_name])?
  let row = sqlite.rows(db, "SELECT last_insert_rowid() AS id")?
  row[0]["id"].require(Int)?
}

pure dedupe(values: List[Str]) -> List[Str] {
  var out: List[Str] = []
  for value in values {
    if value not in out { out += [value] }
  }
  out
}

pure days_from_civil(year: Int, month: Int, day: Int) -> Int {
  let y = if month <= 2 { year - 1 } else { year }
  let m = (month + 9) % 12
  365 * y + y / 4 - y / 100 + y / 400 + (153 * m + 2) / 5 + day - 719469
}

pure parse_iso_seconds(text: Str) -> Int? {
  let found = rx"^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.[0-9]+)?(?:Z|([+-])([0-9]{2}):?([0-9]{2}))$".captures(text)
  return null if found.len() < 10
  let year = found[1].parse_int() ?? 0
  let month = found[2].parse_int() ?? 0
  let day = found[3].parse_int() ?? 0
  return null if month < 1 or month > 12 or day < 1 or day > 31
  let hour = found[4].parse_int() ?? 0
  let minute = found[5].parse_int() ?? 0
  let second = found[6].parse_int() ?? 0
  return null if hour > 23 or minute > 59 or second > 60
  var offset = 0
  if found[7] != "" {
    let offset_hours = found[8].parse_int() ?? 0
    let offset_minutes = found[9].parse_int() ?? 0
    offset = offset_hours * 3600 + offset_minutes * 60
    if found[7] == "-" { offset = -offset }
  }
  days_from_civil(year, month, day) * 86400 + hour * 3600 + minute * 60 + second - offset
}

pure review_number(text: Str) -> Int? {
  let trimmed = text.trim()
  match trimmed.parse_int() {
    Ok(value) => if value >= -9007199254740991 and value <= 9007199254740991 { value } else { null }
    Err(_) => null
  }
}

pure ordered_reviews(reviews: List[model.PopularReview]) -> List[model.PopularReview] {
  var out = reviews
  var index = 1
  while index < out.len() {
    let item = out[index]
    var left = index
    while left > 0 {
      let previous = out[left - 1]
      let a_rank = previous.rank
      let b_rank = item.rank
      var before = a_rank < b_rank
      if a_rank == b_rank {
        let a_view = review_number(previous.viewingId) ?? 0
        let b_view = review_number(item.viewingId) ?? 0
        before = a_view <= b_view
      }
      break when before
      out[left] = previous
      left -= 1
    }
    out[left] = item
    index += 1
  }
  out
}

pure rating_halves(rating: Any) -> Int? {
  guard rating != null else { return null }
  var number: Float = 0.0
  match rating.require(Float) {
    Ok(value) => number = value
    Err(_) => match rating.require(Int) {
      Ok(value) => number = value.float()
      Err(_) => return null
    }
  }
  match (number * 2.0).round() {
    Ok(value) => value
    Err(_) => null
  }
}

proc save_one(db: SqliteDb, film: model.FilmMetadata) -> Result[Unit, Error] {
  let id = film.ids.letterboxd
  let exists = db.query("SELECT 1 AS present FROM films WHERE id = ?", [id])?.rows
  if !exists.is_empty() {
    for table in CHILD_TABLES {
      let _ = db.execute(f"DELETE FROM {table} WHERE film_id = ?", [id])?
    }
  }
  let fetched_at = parse_iso_seconds(film.capturedAt)
  fail f"Film has an unreadable capturedAt timestamp: {film.ids.slug}" if fetched_at == null
  var rating_value: Any = null
  var rating_count: Int? = null
  var review_count: Int? = null
  var dist1: Int? = null
  var dist2: Int? = null
  var dist3: Int? = null
  var dist4: Int? = null
  var dist5: Int? = null
  var dist6: Int? = null
  var dist7: Int? = null
  var dist8: Int? = null
  var dist9: Int? = null
  var dist10: Int? = null
  if let ratings = film.ratings {
    rating_value = ratings.value
    rating_count = ratings.count
    review_count = ratings.reviewCount
    let distribution = ratings.distribution
    if distribution.len() != 0 and distribution.len() != 10 {
      fail f"Film has {distribution.len()} rating buckets instead of 10: {film.ids.slug}"
    }
    if distribution.len() == 10 {
      dist1 = distribution[0]
      dist2 = distribution[1]
      dist3 = distribution[2]
      dist4 = distribution[3]
      dist5 = distribution[4]
      dist6 = distribution[5]
      dist7 = distribution[6]
      dist8 = distribution[7]
      dist9 = distribution[8]
      dist10 = distribution[9]
    }
  }
  var watched: Int? = null
  var listed: Int? = null
  var liked: Int? = null
  if let statistics = film.statistics {
    watched = statistics.watched
    listed = statistics.listed
    liked = statistics.liked
  }
  let poster = encode_artwork_url(film.artwork.posterUrl, id, film.ids.slug)?
  let backdrop = encode_artwork_url(film.artwork.backdropUrl, id, film.ids.slug)?
  let _ = db.execute("INSERT INTO films (id, slug, title, original_title, year, release_date, runtime_minutes, tagline, synopsis, poster_url, backdrop_url, imdb_id, tmdb_id, tmdb_type, rating, rating_count, review_count, rating_dist_1, rating_dist_2, rating_dist_3, rating_dist_4, rating_dist_5, rating_dist_6, rating_dist_7, rating_dist_8, rating_dist_9, rating_dist_10, watched_count, listed_count, liked_count, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET slug = excluded.slug, title = excluded.title, original_title = excluded.original_title, year = excluded.year, release_date = excluded.release_date, runtime_minutes = excluded.runtime_minutes, tagline = excluded.tagline, synopsis = excluded.synopsis, poster_url = excluded.poster_url, backdrop_url = excluded.backdrop_url, imdb_id = excluded.imdb_id, tmdb_id = excluded.tmdb_id, tmdb_type = excluded.tmdb_type, rating = excluded.rating, rating_count = excluded.rating_count, review_count = excluded.review_count, rating_dist_1 = excluded.rating_dist_1, rating_dist_2 = excluded.rating_dist_2, rating_dist_3 = excluded.rating_dist_3, rating_dist_4 = excluded.rating_dist_4, rating_dist_5 = excluded.rating_dist_5, rating_dist_6 = excluded.rating_dist_6, rating_dist_7 = excluded.rating_dist_7, rating_dist_8 = excluded.rating_dist_8, rating_dist_9 = excluded.rating_dist_9, rating_dist_10 = excluded.rating_dist_10, watched_count = excluded.watched_count, listed_count = excluded.listed_count, liked_count = excluded.liked_count, fetched_at = excluded.fetched_at",
    [
      parameter(id), parameter(film.ids.slug), parameter(film.title), parameter(film.originalTitle), parameter(film.year), parameter(film.releaseDate), parameter(film.runtimeMinutes),
      parameter(film.tagline), parameter(film.synopsis), parameter(poster), parameter(backdrop), parameter(film.ids.imdb), parameter(film.ids.tmdb), parameter(film.ids.tmdbType),
      parameter(rating_value), parameter(rating_count), parameter(review_count), parameter(dist1), parameter(dist2), parameter(dist3), parameter(dist4), parameter(dist5), parameter(dist6), parameter(dist7), parameter(dist8), parameter(dist9), parameter(dist10),
      parameter(watched), parameter(listed), parameter(liked), parameter(fetched_at),
    ])?
  let genre_names = dedupe(film.genres)
  for index in range(genre_names.len()) {
    let name = genre_names[index]
    let _ = db.execute("INSERT INTO film_genres (film_id, genre_id, position) VALUES (?, ?, ?)", [id, lookup(db, "genres", name)?, index])?
  }
  let theme_names = dedupe(film.themes)
  for index in range(theme_names.len()) {
    let name = theme_names[index]
    let _ = db.execute("INSERT INTO film_themes (film_id, theme_id, position) VALUES (?, ?, ?)", [id, lookup(db, "themes", name)?, index])?
  }
  let studio_names = dedupe(film.studios)
  for index in range(studio_names.len()) {
    let name = studio_names[index]
    let _ = db.execute("INSERT INTO film_studios (film_id, studio_id, position) VALUES (?, ?, ?)", [id, lookup(db, "studios", name)?, index])?
  }
  let country_names = dedupe(film.countries)
  for index in range(country_names.len()) {
    let name = country_names[index]
    let _ = db.execute("INSERT INTO film_countries (film_id, country_id, position) VALUES (?, ?, ?)", [id, lookup(db, "countries", name)?, index])?
  }
  let language_names = dedupe(film.spokenLanguages)
  for index in range(language_names.len()) {
    let name = language_names[index]
    let primary = if name == film.primaryLanguage { 1 } else { 0 }
    let _ = db.execute("INSERT INTO film_languages (film_id, language_id, position, is_primary) VALUES (?, ?, ?, ?)", [id, lookup(db, "languages", name)?, index, primary])?
  }
  if let primary = film.primaryLanguage {
    if primary not in film.spokenLanguages {
      let _ = db.execute("INSERT INTO film_languages (film_id, language_id, position, is_primary) VALUES (?, ?, ?, ?)", [id, lookup(db, "languages", primary)?, -1, 1])?
    }
  }
  for index in range(film.alternativeTitles.len()) {
    let _ = db.execute("INSERT INTO alternative_titles (film_id, position, title) VALUES (?, ?, ?)", [id, index, film.alternativeTitles[index]])?
  }
  for index in range(film.cast.len()) {
    let member = film.cast[index]
    let person = person_id(db, operations.url_pathname(member.url)?, member.name)?
    var character_id: Int? = null
    if let character = member.character { character_id = lookup(db, "characters", character)? }
    let _ = db.execute("INSERT INTO cast_members (film_id, person_id, position, character_id) VALUES (?, ?, ?, ?)", [id, person, index, parameter(character_id)])?
  }
  for credit in film.crew {
    let role = lookup(db, "roles", credit.role)?
    for index in range(credit.people.len()) {
      let member = credit.people[index]
      let person = person_id(db, operations.url_pathname(member.url)?, member.name)?
      let _ = db.execute("INSERT INTO crew_members (film_id, role_id, person_id, position) VALUES (?, ?, ?, ?)", [id, role, person, index])?
    }
  }
  for release in film.releases {
    let type_id = lookup(db, "release_types", release.type)?
    if release.countries.len() == 0 {
      let _ = db.execute("INSERT INTO releases (film_id, date, type_id, country_id, certification_id, note_id) VALUES (?, ?, ?, ?, ?, ?)", [id, release.date, type_id, null, null, null])?
    }
    for country in release.countries {
      let country_id = lookup(db, "countries", country.name)?
      var certification_id: Int? = null
      if let certification = country.certification { certification_id = lookup(db, "certifications", certification)? }
      var note_id: Int? = null
      if let note = country.note { note_id = lookup(db, "release_notes", note)? }
      let _ = db.execute("INSERT INTO releases (film_id, date, type_id, country_id, certification_id, note_id) VALUES (?, ?, ?, ?, ?, ?)", [id, release.date, type_id, country_id, parameter(certification_id), parameter(note_id)])?
    }
  }
  let ordered = ordered_reviews(film.popularReviews)
  for review in ordered {
    let viewing = review_number(review.viewingId)
    fail f"Review has a non-numeric viewing id: {review.viewingId}" if viewing == null
    let author = author_id(db, review.authorUsername, review.authorDisplayName)?
    let _ = db.execute("INSERT INTO reviews (viewing_id, film_id, author_id, rank, rating_halves, language, spoilers, like_count, comment_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", [
      parameter(viewing), id, author, review.rank, parameter(rating_halves(review.rating)), parameter(review.language),
      if review.containsSpoilers { 1 } else { 0 }, review.likeCount, review.commentCount,
    ])?
  }
  if ordered.len() > 0 {
    let bodies = [review.bodyHtml for review in ordered]
    let _ = db.execute("INSERT INTO review_bodies (film_id, bodies) VALUES (?, ?)", [id, pack_review_bodies(bodies)?])?
  }
  Ok(())
}

## Save films in one transaction.
export proc save_films(store: Store, films: List[model.FilmMetadata]) -> Result[Unit, Error] {
  if films.is_empty() { return Ok(()) }
  let _ = store.db.begin(.Immediate)?
  let outcome = try {
    for film in films { save_one(store.db, film)? }
    let _ = store.db.commit()?
    ()
  }
  match outcome {
    Ok(_) => Ok(())
    Err(e) => {
      let _ = store.db.rollback()
      Err(e)
    }
  }
}

## Release date by slug, or null when unknown.
export proc known_release_date(store: Store, slug: Str) -> Result[Str?, Error] {
  let rows = sqlite.rows(store.db, "SELECT release_date FROM films WHERE slug = ?", [slug])?
  if rows.is_empty() { return null }
  let value = rows[0]["release_date"]
  match value.require(Str) { Ok(text) => Ok(text), Err(_) => Ok(null) }
}

## Release date by film href, or null when unknown.
export proc known_release_date_by_href(store: Store, href: Str) -> Result[Str?, Error] {
  let found = rx"^https://letterboxd\.com/film/([^/]+)/?$".captures(href)
  if found.len() < 2 { return null }
  known_release_date(store, found[1])
}

## Number of stored films.
export proc film_count(store: Store) -> Result[Int, Error] {
  let rows = store.db.query("SELECT count(*) FROM films")?.rows
  rows[0][0].require(Int)
}

## Reviews for a film in canonical order, bodies decoded.
export proc film_reviews(store: Store, film_id: Int) -> Result[List[model.StoredReview], Error] {
  let rows = sqlite.rows(store.db, "SELECT r.viewing_id AS viewing_id, r.rank AS rank, a.username AS username, a.display_name AS display_name, r.rating_halves AS rating_halves, r.language AS language, r.spoilers AS spoilers, r.like_count AS like_count, r.comment_count AS comment_count FROM reviews r JOIN authors a ON a.id = r.author_id WHERE r.film_id = ? ORDER BY r.rank, r.viewing_id", [film_id])?
  if rows.is_empty() { return [] }
  let block_rows = sqlite.rows(store.db, "SELECT bodies FROM review_bodies WHERE film_id = ?", [film_id])?
  fail f"Film {film_id} has reviews but no body block" if block_rows.is_empty()
  let block = block_rows[0]["bodies"].require(Bytes)?
  let bodies = unpack_review_bodies(block)?
  if bodies.len() != rows.len() {
    fail f"Review body block for film {film_id} holds {bodies.len()} bodies for {rows.len()} review rows"
  }
  var out: List[model.StoredReview] = []
  for index in range(rows.len()) {
    let row = rows[index]
    let viewing_id = row["viewing_id"].require(Int)?
    out += [model.StoredReview(
      viewingId: f"{viewing_id}",
      rank: row["rank"].require(Int)?,
      authorUsername: row["username"].require(Str)?,
      authorDisplayName: row["display_name"].require(Str)?,
      ratingHalves: cell_int(row["rating_halves"]),
      bodyHtml: bodies[index],
      language: cell_str(row["language"]),
      containsSpoilers: (cell_int(row["spoilers"]) ?? 0) != 0,
      likeCount: row["like_count"].require(Int)?,
      commentCount: row["comment_count"].require(Int)?,
    )]
  }
  out
}

## Expanded artwork URLs, or null when the film is absent.
export proc film_artwork(store: Store, film_id: Int) -> Result[model.StoredArtwork?, Error] {
  let rows = sqlite.rows(store.db, "SELECT id, slug, poster_url, backdrop_url FROM films WHERE id = ?", [film_id])?
  if rows.is_empty() { return null }
  let row = rows[0]
  let id = row["id"].require(Int)?
  let slug = row["slug"].require(Str)?
  let poster = cell_str(row["poster_url"])
  let backdrop = cell_str(row["backdrop_url"])
  model.StoredArtwork(
    posterUrl: expand_artwork_url(poster, id, slug)?,
    backdropUrl: expand_artwork_url(backdrop, id, slug)?,
  )
}

## Release rows with dictionary-encoded fields expanded.
export proc film_releases(store: Store, film_id: Int) -> Result[List[model.StoredRelease], Error] {
  let rows = sqlite.rows(store.db, "SELECT r.date AS date, t.name AS type, c.name AS country, cert.name AS certification, n.note AS note FROM releases r JOIN release_types t ON t.id = r.type_id LEFT JOIN countries c ON c.id = r.country_id LEFT JOIN certifications cert ON cert.id = r.certification_id LEFT JOIN release_notes n ON n.id = r.note_id WHERE r.film_id = ? ORDER BY r.date, c.name", [film_id])?
  var out: List[model.StoredRelease] = []
  for row in rows {
    out += [model.StoredRelease(
      date: row["date"].require(Str)?,
      type: row["type"].require(Str)?,
      country: cell_str(row["country"]),
      certification: cell_str(row["certification"]),
      note: cell_str(row["note"]),
    )]
  }
  out
}

## Cast rows with character names expanded.
export proc film_cast(store: Store, film_id: Int) -> Result[List[model.StoredCastMember], Error] {
  let rows = sqlite.rows(store.db, "SELECT cm.position AS position, p.path AS personPath, p.name AS personName, ch.name AS character FROM cast_members cm JOIN people p ON p.id = cm.person_id LEFT JOIN characters ch ON ch.id = cm.character_id WHERE cm.film_id = ? ORDER BY cm.position", [film_id])?
  var out: List[model.StoredCastMember] = []
  for row in rows {
    out += [model.StoredCastMember(
      position: row["position"].require(Int)?,
      personPath: row["personPath"].require(Str)?,
      personName: row["personName"].require(Str)?,
      character: cell_str(row["character"]),
    )]
  }
  out
}

## Years whose month-0 scan completed.
export proc completed_years(store: Store) -> Result[List[Int], Error] {
  let rows = store.db.query("SELECT year FROM scans WHERE month = 0")?.rows
  [row[0].require(Int)? for row in rows]
}

## Record a completed scan.
export proc record_scan(store: Store, year: Int, month: Int, film_count_value: Int) -> Result[Unit, Error] {
  let _ = store.db.execute("INSERT INTO scans (year, month, finished_at, film_count) VALUES (?, ?, ?, ?) ON CONFLICT(year, month) DO UPDATE SET finished_at = excluded.finished_at, film_count = excluded.film_count", [year, month, time.now() / 1000, film_count_value])?
  Ok(())
}

## Saved scan position for a year, or null.
export proc scan_position(store: Store, year: Int) -> Result[model.ScanPosition?, Error] {
  let rows = sqlite.rows(store.db, "SELECT last_page, last_href FROM scan_positions WHERE year = ?", [year])?
  if rows.is_empty() { return null }
  model.ScanPosition(
    lastPage: rows[0]["last_page"].require(Int)?,
    lastHref: rows[0]["last_href"].require(Str)?,
  )
}

## Save a year scan position.
export proc save_scan_position(store: Store, year: Int, last_page: Int, last_href: Str) -> Result[Unit, Error] {
  let _ = store.db.execute("INSERT INTO scan_positions (year, last_page, last_href) VALUES (?, ?, ?) ON CONFLICT(year) DO UPDATE SET last_page = excluded.last_page, last_href = excluded.last_href", [year, last_page, last_href])?
  Ok(())
}

## Drop a year scan position.
export proc clear_scan_position(store: Store, year: Int) -> Result[Unit, Error] {
  let _ = store.db.execute("DELETE FROM scan_positions WHERE year = ?", [year])?
  Ok(())
}

## Repopulate the FTS table from stored films.
export proc rebuild_fts(store: Store) -> Result[Unit, Error] {
  let _ = store.db.execute("DROP TABLE IF EXISTS films_fts")?
  let _ = store.db.execute(FTS_DDL)?
  let _ = store.db.execute("INSERT INTO films_fts(film_id, title, original_title, alt_titles) SELECT f.id, f.title, COALESCE(f.original_title, ''), COALESCE((SELECT group_concat(title, ' ') FROM alternative_titles WHERE film_id = f.id), '') FROM films f")?
  Ok(())
}

## Checkpoint and close the archive.
export proc close(store: Store) -> Result[Unit, Error] {
  let _ = store.db.query("PRAGMA wal_checkpoint(TRUNCATE)")?
  let _ = store.db.close()?
  Ok(())
}

## Open an existing archive read-only.
export proc open_readable(path: Path) -> Result[SqliteDb, Error] {
  if !path.exists()? { fail f"Letterboxd archive does not exist: {path.display()}" }
  sqlite.open(path, mode: .ReadOnly)
}
