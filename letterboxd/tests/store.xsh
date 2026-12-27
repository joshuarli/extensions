use model
use store

const FILM_JSON = r"""{"capturedAt":"2026-01-01T00:00:00.000Z","ids":{"letterboxd":101,"slug":"example-2025","imdb":"tt0000101","tmdb":55,"tmdbType":"movie"},"title":"Example","originalTitle":"Exemple","year":2025,"tagline":"A tagline","synopsis":"A synopsis","runtimeMinutes":95,"releaseDate":"2025-01-15","genres":["Drama","Thriller"],"themes":["Theme one"],"studios":["Studio one"],"countries":["USA","France"],"primaryLanguage":"English","spokenLanguages":["French","English"],"alternativeTitles":["Alt one","Alt two"],"cast":[{"name":"Actor One","url":"https://letterboxd.com/actor/actor-one/","character":"Character one"},{"name":"Actor Two","url":"https://letterboxd.com/actor/actor-two/","character":null}],"crew":[{"role":"Director","people":[{"name":"Director One","url":"https://letterboxd.com/director/director-one/"}]},{"role":"Writer","people":[{"name":"Writer One","url":"https://letterboxd.com/writer/writer-one/"},{"name":"Writer Two","url":"https://letterboxd.com/writer/writer-two/"}]}],"releases":[{"date":"2025-01-10","type":"Premiere","countries":[{"name":"France","certification":null,"note":"Festival"}]},{"date":"2025-01-15","type":"Theatrical","countries":[{"name":"USA","certification":"R","note":null},{"name":"Canada","certification":"18A","note":null}]}],"artwork":{"posterUrl":"https://a.ltrbxd.com/poster.jpg","backdropUrl":"https://a.ltrbxd.com/backdrop.jpg"},"ratings":{"value":3.5,"count":1000,"reviewCount":200,"distribution":[1,2,3,4,5,6,7,8,9,10]},"statistics":{"watched":5000,"listed":600,"liked":700},"popularReviews":[{"rank":1,"viewingId":"123456","authorUsername":"reviewer","authorDisplayName":"A Reviewer","rating":4.5,"bodyHtml":"<p>Loved it</p>","language":"en","containsSpoilers":false,"likeCount":100,"commentCount":5}]}"""

const TS_STORE_SCRIPT = r"""
import { openArchiveStore } from "./letterboxd-archive-cli/src/sqlite-store.ts";
const mode = process.env.MODE;
const path = process.env.DB;
const FILM = JSON.parse(process.env.FILM);
if (mode === "write") {
  const store = openArchiveStore(path);
  store.saveFilms([FILM]);
  store.saveScanPosition(2025, 41, "https://letterboxd.com/film/example/");
  store.recordScan(2024, 0, 1);
  store.close();
  process.stdout.write("written");
} else {
  const store = openArchiveStore(path);
  const out = {
    count: store.filmCount(),
    known: store.knownReleaseDate("example-2025"),
    position: store.scanPosition(2025),
    years: [...store.completedYears()].sort((a, b) => a - b),
    reviews: store.filmReviews(101),
    artwork: store.filmArtwork(101),
    releases: store.filmReleases(101),
    cast: store.filmCast(101),
  };
  store.close();
  process.stdout.write(JSON.stringify(out));
}
"""

proc home_of(ctx: TestContext) -> Result[Path, Error] { path.absolute(ctx.file)?.parent().parent() }

proc film() -> Result[model.FilmMetadata, Error] {
  Ok(json.decode(FILM_JSON)?.require(model.FilmMetadata)?)
}

proc sql_rows(database_path: Path, sql: Str) -> Result[List[List[Any]], Error] {
  let db = sqlite.open(database_path, mode: .ReadOnly)?
  let result = db.query(sql)?
  let rows = result.rows
  let _ = db.close()
  var converted: List[List[Any]] = []
  for row in rows {
    var cells: List[Any] = []
    for cell in row { cells += [cell] }
    converted += [cells]
  }
  Ok(converted)
}

proc table_names() -> List[Str] {
  [
    "films", "people", "roles", "genres", "themes", "studios", "countries", "languages", "release_types",
    "authors", "film_genres", "film_themes", "film_studios", "film_countries", "film_languages",
    "alternative_titles", "characters", "cast_members", "crew_members", "certifications", "release_notes",
    "releases", "reviews",
  ]
}

proc table_rows(database_path: Path, table: Str) -> Result[List[Str], Error] {
  let db = sqlite.open(database_path, mode: .ReadOnly)?
  let rows = sqlite.rows(db, f"SELECT * FROM {table}")?
  let _ = db.close()
  var out: List[Str] = []
  for row in rows { out += [json.encode(row)?] }
  Ok(out |> sort())
}

type Summary = {
  count: Int,
  known: Str?,
  position: model.ScanPosition?,
  years: List[Int],
  reviews: List[model.StoredReview],
  artwork: model.StoredArtwork?,
  releases: List[model.StoredRelease],
  cast: List[model.StoredCastMember],
}

proc read_summary(archive: store.Store) -> Result[Summary, Error] {
  Summary(
    count: store.film_count(archive)?,
    known: store.known_release_date(archive, "example-2025")?,
    position: store.scan_position(archive, 2025)?,
    years: store.completed_years(archive)? |> sort(),
    reviews: store.film_reviews(archive, 101)?,
    artwork: store.film_artwork(archive, 101)?,
    releases: store.film_releases(archive, 101)?,
    cast: store.film_cast(archive, 101)?,
  )
}

proc zlib_single(text: Str) -> Result[Bytes, Error] {
  tempdir dir {
    (dir / "in").write(text)
    compression.transform(dir / "in", dir / "out", format: "zlib", level: 6)?
    (dir / "out").read_bytes()?
  }
}

proc build_v4(database_path: Path) -> Result[Unit, Error] {
  let db = sqlite.open(database_path)?
  let _ = db.query("PRAGMA journal_mode = WAL")?
  for sql in [
    "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS films (id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL, original_title TEXT, year INTEGER, release_date TEXT, runtime_minutes INTEGER, tagline TEXT, synopsis TEXT, poster_url TEXT, backdrop_url TEXT, imdb_id TEXT, tmdb_id INTEGER, tmdb_type TEXT, rating REAL, rating_count INTEGER, review_count INTEGER, rating_dist_1 INTEGER, rating_dist_2 INTEGER, rating_dist_3 INTEGER, rating_dist_4 INTEGER, rating_dist_5 INTEGER, rating_dist_6 INTEGER, rating_dist_7 INTEGER, rating_dist_8 INTEGER, rating_dist_9 INTEGER, rating_dist_10 INTEGER, watched_count INTEGER, listed_count INTEGER, liked_count INTEGER, fetched_at INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS people (id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, name TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS roles (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE)",
    "CREATE TABLE IF NOT EXISTS genres (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE)",
    "CREATE TABLE IF NOT EXISTS themes (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE)",
    "CREATE TABLE IF NOT EXISTS studios (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE)",
    "CREATE TABLE IF NOT EXISTS countries (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE)",
    "CREATE TABLE IF NOT EXISTS languages (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE)",
    "CREATE TABLE IF NOT EXISTS release_types (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE)",
    "CREATE TABLE IF NOT EXISTS authors (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS film_genres (film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, genre_id INTEGER NOT NULL REFERENCES genres(id), position INTEGER NOT NULL, PRIMARY KEY (film_id, genre_id))",
    "CREATE TABLE IF NOT EXISTS film_themes (film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, theme_id INTEGER NOT NULL REFERENCES themes(id), position INTEGER NOT NULL, PRIMARY KEY (film_id, theme_id))",
    "CREATE TABLE IF NOT EXISTS film_studios (film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, studio_id INTEGER NOT NULL REFERENCES studios(id), position INTEGER NOT NULL, PRIMARY KEY (film_id, studio_id))",
    "CREATE TABLE IF NOT EXISTS film_countries (film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, country_id INTEGER NOT NULL REFERENCES countries(id), position INTEGER NOT NULL, PRIMARY KEY (film_id, country_id))",
    "CREATE TABLE IF NOT EXISTS film_languages (film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, language_id INTEGER NOT NULL REFERENCES languages(id), position INTEGER NOT NULL, is_primary INTEGER NOT NULL CHECK (is_primary IN (0, 1)), PRIMARY KEY (film_id, language_id))",
    "CREATE TABLE IF NOT EXISTS alternative_titles (film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, position INTEGER NOT NULL, title TEXT NOT NULL, PRIMARY KEY (film_id, position))",
    "CREATE TABLE IF NOT EXISTS cast_members (film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, person_id INTEGER NOT NULL REFERENCES people(id), position INTEGER NOT NULL, character_name TEXT, PRIMARY KEY (film_id, position))",
    "CREATE INDEX IF NOT EXISTS cast_members_person ON cast_members(person_id)",
    "CREATE TABLE IF NOT EXISTS crew_members (film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, role_id INTEGER NOT NULL REFERENCES roles(id), person_id INTEGER NOT NULL REFERENCES people(id), position INTEGER NOT NULL, PRIMARY KEY (film_id, role_id, position))",
    "CREATE INDEX IF NOT EXISTS crew_members_person ON crew_members(person_id)",
    "CREATE TABLE IF NOT EXISTS releases (film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, date TEXT NOT NULL, type_id INTEGER NOT NULL REFERENCES release_types(id), country_id INTEGER REFERENCES countries(id), certification TEXT, note TEXT)",
    "CREATE INDEX IF NOT EXISTS releases_film ON releases(film_id)",
    "CREATE TABLE IF NOT EXISTS reviews (viewing_id INTEGER PRIMARY KEY, film_id INTEGER NOT NULL REFERENCES films(id) ON DELETE CASCADE, author_id INTEGER NOT NULL REFERENCES authors(id), rank INTEGER NOT NULL, rating_halves INTEGER CHECK (rating_halves BETWEEN 1 AND 10), body_html BLOB NOT NULL, language TEXT, spoilers INTEGER NOT NULL CHECK (spoilers IN (0, 1)), like_count INTEGER NOT NULL, comment_count INTEGER NOT NULL)",
    "CREATE INDEX IF NOT EXISTS reviews_film ON reviews(film_id, rank)",
    "CREATE TABLE IF NOT EXISTS scans (year INTEGER NOT NULL, month INTEGER NOT NULL, finished_at INTEGER NOT NULL, film_count INTEGER NOT NULL, PRIMARY KEY (year, month))",
    "CREATE TABLE IF NOT EXISTS scan_positions (year INTEGER PRIMARY KEY, last_page INTEGER NOT NULL, last_href TEXT NOT NULL)",
  ] { let _ = db.execute(sql)? }
  let _ = db.execute("INSERT INTO meta (key, value) VALUES ('schema_version', '4')")?
  let _ = db.execute("INSERT INTO films (id, slug, title, original_title, year, release_date, runtime_minutes, tagline, synopsis, poster_url, backdrop_url, imdb_id, tmdb_id, tmdb_type, rating, rating_count, review_count, rating_dist_1, rating_dist_2, rating_dist_3, rating_dist_4, rating_dist_5, rating_dist_6, rating_dist_7, rating_dist_8, rating_dist_9, rating_dist_10, watched_count, listed_count, liked_count, fetched_at) VALUES (101, 'example-2025', 'Example', 'Exemple', 2025, '2025-01-15', 95, 'A tagline', 'A synopsis', 'https://a.ltrbxd.com/poster.jpg', 'https://a.ltrbxd.com/backdrop.jpg', 'tt0000101', 55, 'movie', 3.5, 1000, 200, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 5000, 600, 700, 1767225600)")?
  let _ = db.execute("INSERT INTO people (id, path, name) VALUES (1, '/actor/actor-one/', 'Actor One'), (2, '/actor/actor-two/', 'Actor Two'), (3, '/director/director-one/', 'Director One'), (4, '/writer/writer-one/', 'Writer One'), (5, '/writer/writer-two/', 'Writer Two')")?
  let _ = db.execute("INSERT INTO roles (id, name) VALUES (1, 'Director'), (2, 'Writer')")?
  let _ = db.execute("INSERT INTO genres (id, name) VALUES (1, 'Drama'), (2, 'Thriller')")?
  let _ = db.execute("INSERT INTO themes (id, name) VALUES (1, 'Theme one')")?
  let _ = db.execute("INSERT INTO studios (id, name) VALUES (1, 'Studio one')")?
  let _ = db.execute("INSERT INTO countries (id, name) VALUES (1, 'USA'), (2, 'France'), (3, 'Canada')")?
  let _ = db.execute("INSERT INTO languages (id, name) VALUES (1, 'French'), (2, 'English')")?
  let _ = db.execute("INSERT INTO release_types (id, name) VALUES (1, 'Premiere'), (2, 'Theatrical')")?
  let _ = db.execute("INSERT INTO authors (id, username, display_name) VALUES (1, 'reviewer', 'A Reviewer')")?
  let _ = db.execute("INSERT INTO film_genres VALUES (101, 1, 0), (101, 2, 1)")?
  let _ = db.execute("INSERT INTO film_themes VALUES (101, 1, 0)")?
  let _ = db.execute("INSERT INTO film_studios VALUES (101, 1, 0)")?
  let _ = db.execute("INSERT INTO film_countries VALUES (101, 1, 0), (101, 2, 1)")?
  let _ = db.execute("INSERT INTO film_languages VALUES (101, 1, 0, 0), (101, 2, 1, 1)")?
  let _ = db.execute("INSERT INTO alternative_titles VALUES (101, 0, 'Alt one'), (101, 1, 'Alt two')")?
  let _ = db.execute("INSERT INTO cast_members VALUES (101, 1, 0, 'Character one'), (101, 2, 1, NULL)")?
  let _ = db.execute("INSERT INTO crew_members VALUES (101, 1, 3, 0), (101, 2, 4, 0), (101, 2, 5, 1)")?
  let _ = db.execute("INSERT INTO releases VALUES (101, '2025-01-10', 1, 2, NULL, 'Festival'), (101, '2025-01-15', 2, 1, 'R', NULL), (101, '2025-01-15', 2, 3, '18A', NULL)")?
  let _ = db.execute("INSERT INTO reviews VALUES (123456, 101, 1, 1, 9, ?, 'en', 0, 100, 5)", [zlib_single("<p>Loved it</p>")?])?
  let _ = db.execute("INSERT INTO scans VALUES (2025, 0, 1767225600, 1)")?
  let _ = db.execute("INSERT INTO scan_positions VALUES (2025, 41, 'https://letterboxd.com/film/example/')")?
  let _ = db.query("PRAGMA wal_checkpoint(TRUNCATE)")?
  let _ = db.close()?
  Ok(())
}

test store_round_trips_film_through_normalized_relations { |ctx|
  let dir = test.temp_dir(ctx)?
  let database_path = store.archive_database_path(dir)
  let archive = store.open(database_path)?
  let value = film()?
  store.save_films(archive, [value])?
  assert store.film_count(archive)? == 1
  assert store.known_release_date(archive, "example-2025")? == "2025-01-15"
  assert store.known_release_date(archive, "unknown")? == null
  assert store.known_release_date_by_href(archive, "https://letterboxd.com/film/example-2025/")? == "2025-01-15"
  assert store.known_release_date_by_href(archive, "https://letterboxd.com/film/unknown/")? == null
  assert store.known_release_date_by_href(archive, "https://example.com/film/example-2025/")? == null
  store.close(archive)?
  let rows = sql_rows(database_path, "SELECT * FROM films WHERE id = 101")?
  assert rows.len() == 1
  assert (rows[0][1].require(Str)?) == "example-2025"
  assert (rows[0][2].require(Str)?) == "Example"
  assert (rows[0][3].require(Str)?) == "Exemple"
  assert (rows[0][5].require(Str)?) == "2025-01-15"
  assert (rows[0][14].require(Float)?) == 3.5
  assert (rows[0][15].require(Int)?) == 1000
  assert (rows[0][27].require(Int)?) == 5000
  assert (rows[0][28].require(Int)?) == 600
  assert (rows[0][17].require(Int)?) == 1
  assert (rows[0][26].require(Int)?) == 10
  assert (rows[0][30].require(Int)?) == 1767225600
  let genres = sql_rows(database_path, "SELECT name FROM genres JOIN film_genres ON id = genre_id WHERE film_id = 101 ORDER BY position")?
  assert [row[0].require(Str)? for row in genres] == ["Drama", "Thriller"]
  let languages = sql_rows(database_path, "SELECT name, is_primary FROM languages JOIN film_languages ON id = language_id WHERE film_id = 101 ORDER BY position")?
  assert [row[0].require(Str)? for row in languages] == ["French", "English"]
  assert languages[0][1].require(Int)? == 0 and languages[1][1].require(Int)? == 1
  let titles = sql_rows(database_path, "SELECT title FROM alternative_titles WHERE film_id = 101 ORDER BY position")?
  assert [row[0].require(Str)? for row in titles] == ["Alt one", "Alt two"]
  let cast = sql_rows(database_path, "SELECT people.name, characters.name FROM people JOIN cast_members ON cast_members.person_id = people.id LEFT JOIN characters ON characters.id = cast_members.character_id WHERE cast_members.film_id = 101 ORDER BY cast_members.position")?
  assert cast[0][0].require(Str)? == "Actor One" and cast[0][1].require(Str)? == "Character one"
  assert (cast[1][1].require(Str?) ?? "x") == null
  let crew = sql_rows(database_path, "SELECT roles.name, people.name FROM crew_members JOIN roles ON roles.id = role_id JOIN people ON people.id = person_id WHERE film_id = 101 ORDER BY roles.name, position")?
  assert [[row[0].require(Str)?, row[1].require(Str)?] for row in crew] == [["Director", "Director One"], ["Writer", "Writer One"], ["Writer", "Writer Two"]]
  let releases = sql_rows(database_path, "SELECT date, release_types.name, countries.name, certifications.name, release_notes.note FROM releases JOIN release_types ON release_types.id = type_id JOIN countries ON countries.id = country_id LEFT JOIN certifications ON certifications.id = releases.certification_id LEFT JOIN release_notes ON release_notes.id = releases.note_id WHERE film_id = 101 ORDER BY date, countries.name")?
  assert releases.len() == 3
  assert releases[0][0].require(Str)? == "2025-01-10" and releases[0][4].require(Str)? == "Festival"
  assert releases[2][3].require(Str)? == "R"
  let reviews = sql_rows(database_path, "SELECT printf('%s', rank), printf('%s', rating_halves), username, display_name FROM reviews JOIN authors ON authors.id = author_id WHERE film_id = 101")?
  assert reviews[0][3].require(Str)? == "A Reviewer"
  let block_rows = sql_rows(database_path, "SELECT bodies FROM review_bodies WHERE film_id = 101")?
  assert store.unpack_review_bodies(block_rows[0][0].require(Bytes)?)? == ["<p>Loved it</p>"]
  let reopened = store.open(database_path)?
  let artwork = store.film_artwork(reopened, 101)?
  assert artwork?.posterUrl == "https://a.ltrbxd.com/poster.jpg"
  store.close(reopened)?
}

test resave_replaces_a_films_rows_and_deduplicates_lookups { |ctx|
  let dir = test.temp_dir(ctx)?
  let database_path = store.archive_database_path(dir)
  let archive = store.open(database_path)?
  let value = film()?
  store.save_films(archive, [value])?
  let updated = model.FilmMetadata(
    capturedAt: value.capturedAt,
    ids: value.ids,
    title: "Example retitled",
    originalTitle: value.originalTitle,
    year: value.year,
    tagline: value.tagline,
    synopsis: value.synopsis,
    runtimeMinutes: value.runtimeMinutes,
    releaseDate: value.releaseDate,
    genres: ["Drama"],
    themes: value.themes,
    studios: value.studios,
    countries: value.countries,
    primaryLanguage: value.primaryLanguage,
    spokenLanguages: value.spokenLanguages,
    alternativeTitles: value.alternativeTitles,
    cast: [model.CastMember(name: "Actor One", url: "https://letterboxd.com/actor/actor-one/", character: "New character")],
    crew: value.crew,
    releases: value.releases,
    artwork: value.artwork,
    ratings: value.ratings,
    statistics: value.statistics,
    popularReviews: [],
  )
  store.save_films(archive, [updated])?
  assert store.film_count(archive)? == 1
  store.close(archive)?
  assert (sql_rows(database_path, "SELECT title FROM films WHERE id = 101")?[0][0].require(Str)?) == "Example retitled"
  assert (sql_rows(database_path, "SELECT count(*) FROM film_genres WHERE film_id = 101")?[0][0].require(Int)?) == 1
  assert (sql_rows(database_path, "SELECT count(*) FROM genres")?[0][0].require(Int)?) == 2
  assert (sql_rows(database_path, "SELECT count(*) FROM people")?[0][0].require(Int)?) == 5
  assert (sql_rows(database_path, "SELECT count(*) FROM cast_members WHERE film_id = 101")?[0][0].require(Int)?) == 1
  assert (sql_rows(database_path, "SELECT count(*) FROM reviews WHERE film_id = 101")?[0][0].require(Int)?) == 0
}

test distinct_films_may_share_imdb_and_tmdb_ids { |ctx|
  let dir = test.temp_dir(ctx)?
  let database_path = store.archive_database_path(dir)
  let archive = store.open(database_path)?
  let first = film()?
  let second = model.FilmMetadata(
    capturedAt: first.capturedAt,
    ids: model.FilmIds(letterboxd: 202, slug: "example-2025-copy", imdb: first.ids.imdb, tmdb: first.ids.tmdb, tmdbType: first.ids.tmdbType),
    title: "Example copy",
    originalTitle: first.originalTitle,
    year: first.year,
    tagline: first.tagline,
    synopsis: first.synopsis,
    runtimeMinutes: first.runtimeMinutes,
    releaseDate: first.releaseDate,
    genres: first.genres,
    themes: first.themes,
    studios: first.studios,
    countries: first.countries,
    primaryLanguage: first.primaryLanguage,
    spokenLanguages: first.spokenLanguages,
    alternativeTitles: first.alternativeTitles,
    cast: first.cast,
    crew: first.crew,
    releases: first.releases,
    artwork: first.artwork,
    ratings: first.ratings,
    statistics: first.statistics,
    popularReviews: [model.PopularReview(rank: 1, viewingId: "654321", authorUsername: "reviewer", authorDisplayName: "A Reviewer", rating: 4.5, bodyHtml: "<p>Loved it</p>", language: "en", containsSpoilers: false, likeCount: 100, commentCount: 5)],
  )
  store.save_films(archive, [first, second])?
  assert store.film_count(archive)? == 2
  store.close(archive)?
  let imdb_index = sql_rows(database_path, "SELECT sql FROM sqlite_master WHERE name = 'films_imdb'")?[0][0].require(Str)?
  assert imdb_index.starts_with("CREATE INDEX") and !("UNIQUE" in imdb_index)
  let tmdb_index = sql_rows(database_path, "SELECT sql FROM sqlite_master WHERE name = 'films_tmdb'")?[0][0].require(Str)?
  assert tmdb_index.starts_with("CREATE INDEX") and !("UNIQUE" in tmdb_index)
  let shared = sql_rows(database_path, "SELECT id FROM films WHERE imdb_id = 'tt0000101' ORDER BY id")?
  assert [row[0].require(Int)? for row in shared] == [101, 202]
}

test artwork_template_urls_factor_and_round_trip {
  let poster = "https://a.ltrbxd.com/resized/film-poster/1/0/1/101-example-2025-0-600-0-900-crop.jpg?v=abcdef0123"
  assert store.encode_artwork_url(poster, 101, "example-2025")? == "F:p:abcdef0123"
  assert store.expand_artwork_url("F:p:abcdef0123", 101, "example-2025")? == poster
  let backdrop = "https://a.ltrbxd.com/resized/alternative-backdrop/1/0/1/tmdb/k3131-1920-1920-1080-1080-crop-000000.jpg?v=00f16aac60"
  assert store.encode_artwork_url(backdrop, 101, "example-2025")? == "F:b:k3131:00f16aac60"
  assert store.expand_artwork_url("F:b:k3131:00f16aac60", 101, "example-2025")? == backdrop
  assert store.encode_artwork_url("https://a.ltrbxd.com/poster.jpg", 101, "example-2025")? == "https://a.ltrbxd.com/poster.jpg"
  assert store.encode_artwork_url(poster, 999, "example-2025")? == poster
  assert store.encode_artwork_url(null, 101, "example-2025")? == null
  assert store.expand_artwork_url("https://a.ltrbxd.com/poster.jpg", 101, "example-2025")? == "https://a.ltrbxd.com/poster.jpg"
  assert "Corrupt factored artwork URL: F:x" in (match store.expand_artwork_url("F:x", 101, "example-2025") {
    Ok(_) => { fail "expected corrupt artwork error" }
    Err(error) => error.message
  })
}

test save_rejects_slug_conflict_without_deleting_either_film { |ctx|
  let dir = test.temp_dir(ctx)?
  let database_path = store.archive_database_path(dir)
  let archive = store.open(database_path)?
  let value = film()?
  store.save_films(archive, [value])?
  let conflicting = model.FilmMetadata(
    capturedAt: value.capturedAt,
    ids: model.FilmIds(letterboxd: 303, slug: "example-2025", imdb: value.ids.imdb, tmdb: value.ids.tmdb, tmdbType: value.ids.tmdbType),
    title: value.title,
    originalTitle: value.originalTitle,
    year: value.year,
    tagline: value.tagline,
    synopsis: value.synopsis,
    runtimeMinutes: value.runtimeMinutes,
    releaseDate: value.releaseDate,
    genres: value.genres,
    themes: value.themes,
    studios: value.studios,
    countries: value.countries,
    primaryLanguage: value.primaryLanguage,
    spokenLanguages: value.spokenLanguages,
    alternativeTitles: value.alternativeTitles,
    cast: value.cast,
    crew: value.crew,
    releases: value.releases,
    artwork: value.artwork,
    ratings: value.ratings,
    statistics: value.statistics,
    popularReviews: value.popularReviews,
  )
  let message = match store.save_films(archive, [conflicting]) {
    Ok(_) => { fail "expected slug conflict" }
    Err(error) => error.message
  }
  assert "UNIQUE constraint failed: films.slug" in message, message
  assert store.film_count(archive)? == 1
  store.close(archive)?
  assert (sql_rows(database_path, "SELECT count(*) FROM cast_members WHERE film_id = 101")?[0][0].require(Int)?) == 2
}

test save_rolls_back_a_batch_when_a_film_is_invalid { |ctx|
  let dir = test.temp_dir(ctx)?
  let database_path = store.archive_database_path(dir)
  let archive = store.open(database_path)?
  let value = film()?
  let invalid = model.FilmMetadata(
    capturedAt: value.capturedAt,
    ids: model.FilmIds(letterboxd: 102, slug: "invalid-2025", imdb: value.ids.imdb, tmdb: value.ids.tmdb, tmdbType: value.ids.tmdbType),
    title: value.title,
    originalTitle: value.originalTitle,
    year: value.year,
    tagline: value.tagline,
    synopsis: value.synopsis,
    runtimeMinutes: value.runtimeMinutes,
    releaseDate: value.releaseDate,
    genres: value.genres,
    themes: value.themes,
    studios: value.studios,
    countries: value.countries,
    primaryLanguage: value.primaryLanguage,
    spokenLanguages: value.spokenLanguages,
    alternativeTitles: value.alternativeTitles,
    cast: value.cast,
    crew: value.crew,
    releases: value.releases,
    artwork: value.artwork,
    ratings: value.ratings,
    statistics: value.statistics,
    popularReviews: [model.PopularReview(rank: 1, viewingId: "not-a-number", authorUsername: "reviewer", authorDisplayName: "A Reviewer", rating: 4.5, bodyHtml: "<p>Loved it</p>", language: "en", containsSpoilers: false, likeCount: 100, commentCount: 5)],
  )
  let message = match store.save_films(archive, [value, invalid]) {
    Ok(_) => { fail "expected invalid viewing id" }
    Err(error) => error.message
  }
  assert "viewing id" in message, message
  assert store.film_count(archive)? == 0
  store.save_films(archive, [value])?
  assert store.film_count(archive)? == 1
  store.close(archive)?
}

test taxonomy_names_are_deduplicated_in_order { |ctx|
  let dir = test.temp_dir(ctx)?
  let database_path = store.archive_database_path(dir)
  let archive = store.open(database_path)?
  let value = film()?
  let duplicated = model.FilmMetadata(
    capturedAt: value.capturedAt,
    ids: value.ids,
    title: value.title,
    originalTitle: value.originalTitle,
    year: value.year,
    tagline: value.tagline,
    synopsis: value.synopsis,
    runtimeMinutes: value.runtimeMinutes,
    releaseDate: value.releaseDate,
    genres: value.genres,
    themes: value.themes,
    studios: ["Studio one", "Studio one", "Studio two"],
    countries: value.countries,
    primaryLanguage: value.primaryLanguage,
    spokenLanguages: value.spokenLanguages,
    alternativeTitles: value.alternativeTitles,
    cast: value.cast,
    crew: value.crew,
    releases: value.releases,
    artwork: value.artwork,
    ratings: value.ratings,
    statistics: value.statistics,
    popularReviews: value.popularReviews,
  )
  store.save_films(archive, [duplicated])?
  store.close(archive)?
  let studios = sql_rows(database_path, "SELECT name FROM studios JOIN film_studios ON id = studio_id WHERE film_id = 101 ORDER BY position")?
  assert [row[0].require(Str)? for row in studios] == ["Studio one", "Studio two"]
}

test scan_positions_are_stored_and_cleared_per_release_year { |ctx|
  let dir = test.temp_dir(ctx)?
  let archive = store.open(store.archive_database_path(dir))?
  assert store.scan_position(archive, 2026)? == null
  store.save_scan_position(archive, 2026, 41, "https://letterboxd.com/film/example/")?
  assert store.scan_position(archive, 2026)? == model.ScanPosition(lastPage: 41, lastHref: "https://letterboxd.com/film/example/")
  assert store.scan_position(archive, 2025)? == null
  store.save_scan_position(archive, 2026, 87, "https://letterboxd.com/film/later/")?
  assert (store.scan_position(archive, 2026)? ?? model.ScanPosition(lastPage: 0, lastHref: "")).lastPage == 87
  store.clear_scan_position(archive, 2026)?
  assert store.scan_position(archive, 2026)? == null
  store.close(archive)?
}

test month_scan_positions_are_dropped_once_on_open { |ctx|
  let dir = test.temp_dir(ctx)?
  let database_path = store.archive_database_path(dir)
  let first = store.open(database_path)?
  store.close(first)?
  let db = sqlite.open(database_path)?
  for sql in [
    "DELETE FROM meta WHERE key = 'scan_positions_scope'",
    "INSERT INTO scans VALUES (2025, 1, 100, 1), (2025, 0, 200, 1), (2024, 0, 100, 1), (2024, 6, 200, 1)",
    "INSERT INTO scan_positions VALUES (2025, 7, 'https://letterboxd.com/film/a/'), (2023, 4, 'https://letterboxd.com/film/b/')",
  ] { let _ = db.execute(sql)? }
  let _ = db.close()?
  let repaired = store.open(database_path)?
  assert store.completed_years(repaired)? == [2024]
  assert store.scan_position(repaired, 2025)? == null and store.scan_position(repaired, 2023)? == null
  store.record_scan(repaired, 2023, 6, 1)?
  store.save_scan_position(repaired, 2023, 9, "https://letterboxd.com/film/c/")?
  store.close(repaired)?
  let reopened = store.open(database_path)?
  assert (store.scan_position(reopened, 2023)? ?? model.ScanPosition(lastPage: 0, lastHref: "")).lastPage == 9
  store.close(reopened)?
}

test film_read_apis_reconstruct_reviews_artwork_releases_and_cast { |ctx|
  let dir = test.temp_dir(ctx)?
  let archive = store.open(store.archive_database_path(dir))?
  store.save_films(archive, [film()?])?
  assert store.film_reviews(archive, 101)? == [model.StoredReview(viewingId: "123456", rank: 1, authorUsername: "reviewer", authorDisplayName: "A Reviewer", ratingHalves: 9, bodyHtml: "<p>Loved it</p>", language: "en", containsSpoilers: false, likeCount: 100, commentCount: 5)]
  assert store.film_artwork(archive, 101)? == model.StoredArtwork(posterUrl: "https://a.ltrbxd.com/poster.jpg", backdropUrl: "https://a.ltrbxd.com/backdrop.jpg")
  assert store.film_artwork(archive, 999)? == null
  assert store.film_releases(archive, 101)? == [
    model.StoredRelease(date: "2025-01-10", type: "Premiere", country: "France", certification: null, note: "Festival"),
    model.StoredRelease(date: "2025-01-15", type: "Theatrical", country: "Canada", certification: "18A", note: null),
    model.StoredRelease(date: "2025-01-15", type: "Theatrical", country: "USA", certification: "R", note: null),
  ]
  assert store.film_cast(archive, 101)? == [
    model.StoredCastMember(position: 0, personPath: "/actor/actor-one/", personName: "Actor One", character: "Character one"),
    model.StoredCastMember(position: 1, personPath: "/actor/actor-two/", personName: "Actor Two", character: null),
  ]
  assert store.film_reviews(archive, 999)? == []
  store.close(archive)?
}

test review_bodies_stay_with_their_review_when_ranks_duplicate_or_unsorted { |ctx|
  let dir = test.temp_dir(ctx)?
  let archive = store.open(store.archive_database_path(dir))?
  let base = film()?
  let duplicated = model.FilmMetadata(
    capturedAt: base.capturedAt,
    ids: base.ids,
    title: base.title,
    originalTitle: base.originalTitle,
    year: base.year,
    tagline: base.tagline,
    synopsis: base.synopsis,
    runtimeMinutes: base.runtimeMinutes,
    releaseDate: base.releaseDate,
    genres: base.genres,
    themes: base.themes,
    studios: base.studios,
    countries: base.countries,
    primaryLanguage: base.primaryLanguage,
    spokenLanguages: base.spokenLanguages,
    alternativeTitles: base.alternativeTitles,
    cast: base.cast,
    crew: base.crew,
    releases: base.releases,
    artwork: base.artwork,
    ratings: base.ratings,
    statistics: base.statistics,
    popularReviews: [
      model.PopularReview(rank: 2, viewingId: "222", authorUsername: "second", authorDisplayName: "Second", rating: 3, bodyHtml: "<p>second body</p>", language: "en", containsSpoilers: false, likeCount: 1, commentCount: 0),
      model.PopularReview(rank: 1, viewingId: "333", authorUsername: "first", authorDisplayName: "First", rating: 5, bodyHtml: "<p>first body</p>", language: "en", containsSpoilers: false, likeCount: 2, commentCount: 0),
      model.PopularReview(rank: 1, viewingId: "111", authorUsername: "earlier", authorDisplayName: "Earlier", rating: 4, bodyHtml: "<p>earlier body</p>", language: "en", containsSpoilers: false, likeCount: 3, commentCount: 0),
    ],
  )
  store.save_films(archive, [duplicated])?
  let reviews = store.film_reviews(archive, 101)?
  assert reviews.len() == 3
  assert reviews[0].viewingId == "111" and reviews[0].rank == 1 and reviews[0].bodyHtml == "<p>earlier body</p>"
  assert reviews[1].viewingId == "333" and reviews[1].rank == 1 and reviews[1].bodyHtml == "<p>first body</p>"
  assert reviews[2].viewingId == "222" and reviews[2].rank == 2 and reviews[2].bodyHtml == "<p>second body</p>"
  store.close(archive)?
}

test archive_from_another_schema_version_is_rejected { |ctx|
  let dir = test.temp_dir(ctx)?
  let database_path = store.archive_database_path(dir)
  store.close(store.open(database_path)?)?
  let db = sqlite.open(database_path)?
  let _ = db.execute("UPDATE meta SET value = '2' WHERE key = 'schema_version'")?
  let _ = db.close()?
  let message = match store.open(database_path) {
    Ok(archive) => {
      let _ = store.close(archive)
      fail "expected schema version rejection"
    }
    Err(error) => error.message
  }
  assert "schema version 2" in message and "this build writes version 9" in message, message
}

test v4_archive_migrates_preserving_every_record_to_v9 { |ctx|
  let dir = test.temp_dir(ctx)?
  let database_path = store.archive_database_path(dir)
  build_v4(database_path)?
  let archive = store.open(database_path)?
  assert store.film_count(archive)? == 1
  assert store.known_release_date(archive, "example-2025")? == "2025-01-15"
  assert store.completed_years(archive)? == [2025]
  assert store.scan_position(archive, 2025)? == model.ScanPosition(lastPage: 41, lastHref: "https://letterboxd.com/film/example/")
  store.close(archive)?
  assert (sql_rows(database_path, "SELECT value FROM meta WHERE key = 'schema_version'")?[0][0].require(Str)?) == "9"
  assert (sql_rows(database_path, "SELECT count(*) FROM review_bodies")?[0][0].require(Int)?) == 1
  assert (sql_rows(database_path, "PRAGMA integrity_check")?[0][0].require(Str)?) == "ok"
  let cast_sql = sql_rows(database_path, "SELECT sql FROM sqlite_master WHERE name = 'cast_members'")?[0][0].require(Str)?
  assert "WITHOUT ROWID" in cast_sql
  assert (sql_rows(database_path, "SELECT count(*) FROM film_genres")?[0][0].require(Int)?) == 2
  assert (sql_rows(database_path, "SELECT count(*) FROM cast_members")?[0][0].require(Int)?) == 2
  assert (sql_rows(database_path, "SELECT count(*) FROM crew_members")?[0][0].require(Int)?) == 3
  assert (sql_rows(database_path, "SELECT count(*) FROM releases")?[0][0].require(Int)?) == 3
  assert (sql_rows(database_path, "SELECT count(*) FROM reviews")?[0][0].require(Int)?) == 1
  assert (sql_rows(database_path, "SELECT count(*) FROM films_fts")?[0][0].require(Int)?) == 1
  assert sql_rows(database_path, "SELECT film_id FROM films_fts WHERE films_fts MATCH 'Example'")?[0][0].require(Int)? == 101
  assert sql_rows(database_path, "SELECT film_id FROM films_fts WHERE films_fts MATCH 'Alt'")?[0][0].require(Int)? == 101
  let reopened = store.open(database_path)?
  assert store.film_reviews(reopened, 101)? == [model.StoredReview(viewingId: "123456", rank: 1, authorUsername: "reviewer", authorDisplayName: "A Reviewer", ratingHalves: 9, bodyHtml: "<p>Loved it</p>", language: "en", containsSpoilers: false, likeCount: 100, commentCount: 5)]
  assert store.film_artwork(reopened, 101)? == model.StoredArtwork(posterUrl: "https://a.ltrbxd.com/poster.jpg", backdropUrl: "https://a.ltrbxd.com/backdrop.jpg")
  store.close(reopened)?
}

test interrupted_versions_5_through_8_resume_to_v9 { |ctx|
  for version in ["5", "6", "7", "8"] {
    let dir = test.temp_dir(ctx)?
    let database_path = store.archive_database_path(dir)
    build_v4(database_path)?
    let db = sqlite.open(database_path)?
    let _ = db.execute("UPDATE meta SET value = ? WHERE key = 'schema_version'", [version])?
    let _ = db.close()?
    let archive = store.open(database_path)?
    assert store.film_count(archive)? == 1, version
    let reviews = store.film_reviews(archive, 101)?
    assert reviews.len() == 1 and reviews[0].bodyHtml == "<p>Loved it</p>", version
    store.close(archive)?
    assert (sql_rows(database_path, "SELECT value FROM meta WHERE key = 'schema_version'")?[0][0].require(Str)?) == "9"
    assert (sql_rows(database_path, "PRAGMA integrity_check")?[0][0].require(Str)?) == "ok"
  }
}

test false_v9_stamp_with_a_v4_shape_is_repaired { |ctx|
  let dir = test.temp_dir(ctx)?
  let database_path = store.archive_database_path(dir)
  build_v4(database_path)?
  let db = sqlite.open(database_path)?
  let _ = db.execute("UPDATE meta SET value = '9' WHERE key = 'schema_version'")?
  let _ = db.close()?
  let archive = store.open(database_path)?
  assert store.film_count(archive)? == 1
  assert store.film_reviews(archive, 101)?[0].bodyHtml == "<p>Loved it</p>"
  assert store.film_artwork(archive, 101)? == model.StoredArtwork(posterUrl: "https://a.ltrbxd.com/poster.jpg", backdropUrl: "https://a.ltrbxd.com/backdrop.jpg")
  store.close(archive)?
  assert (sql_rows(database_path, "SELECT value FROM meta WHERE key = 'schema_version'")?[0][0].require(Str)?) == "9"
  assert (sql_rows(database_path, "PRAGMA integrity_check")?[0][0].require(Str)?) == "ok"
}

test future_schema_version_is_rejected_without_modifying_the_file { |ctx|
  let dir = test.temp_dir(ctx)?
  let database_path = store.archive_database_path(dir)
  build_v4(database_path)?
  let db = sqlite.open(database_path)?
  let _ = db.execute("UPDATE meta SET value = '99' WHERE key = 'schema_version'")?
  let _ = db.close()?
  let message = match store.open(database_path) {
    Ok(archive) => {
      let _ = store.close(archive)
      fail "expected future schema rejection"
    }
    Err(error) => error.message
  }
  assert "schema version 99" in message
  assert (sql_rows(database_path, "SELECT value FROM meta WHERE key = 'schema_version'")?[0][0].require(Str)?) == "99"
}

test review_html_is_compressed_with_zlib_at_the_storage_boundary { |ctx|
  let dir = test.temp_dir(ctx)?
  let database_path = store.archive_database_path(dir)
  let archive = store.open(database_path)?
  store.save_films(archive, [film()?])?
  store.close(archive)?
  let block = sql_rows(database_path, "SELECT bodies FROM review_bodies WHERE film_id = 101")?[0][0].require(Bytes)?
  assert block.len() < 100
  assert store.unpack_review_bodies(block)? == ["<p>Loved it</p>"]
  tempdir scratch {
    (scratch / "block").write(block)
    compression.transform(scratch / "block", scratch / "raw", format: "zlib", decode: true)?
    let raw = (scratch / "raw").read_bytes()?
    let length = bytes.unpack_le(raw, 4, 0)?
    assert length == 15
    assert raw.slice(4, length).utf8()? == "<p>Loved it</p>"
  }?
  let bodies = store.pack_review_bodies(["<p>one</p>", "<p>two</p>"])?
  assert store.unpack_review_bodies(bodies)? == ["<p>one</p>", "<p>two</p>"]
  let truncated = match store.unpack_review_bodies(bytes.concat([bytes.from_text("x")])) {
    Ok(_) => { fail "expected corrupt zlib block" }
    Err(_) => "error"
  }
  assert truncated == "error"
}

proc node_store(ctx: TestContext, mode: Str, database_path: Path, output: Bool = true) -> Result[Str, Error] {
  let repo = (home_of(ctx)?).parent()
  var environment: Map[Bytes] = {}
  environment = environment.set("MODE", bytes.from_text(mode))
  environment = environment.set("DB", bytes.from_text(database_path.display()))
  environment = environment.set("FILM", bytes.from_text(FILM_JSON))
  let got = process.capture(process.command_argv("node", ["node", "--input-type=module", "-e", TS_STORE_SCRIPT], cwd: repo, env: environment))?
  assert got.status.ok, got.stderr.decode_lossy()
  Ok(got.stdout.decode_lossy())
}

test xsh_store_opens_typescript_archive_and_both_produce_equal_rows { |ctx|
  let dir = test.temp_dir(ctx)?
  let ts_database = dir / "ts.sqlite"
  let xsh_database = dir / "xsh.sqlite"
  assert node_store(ctx, "write", ts_database)? == "written"
  let expected_text = node_store(ctx, "read", ts_database)?
  let expected = json.decode(expected_text)?
  let opened_ts = store.open(ts_database)?
  let ts_summary = read_summary(opened_ts)?
  store.close(opened_ts)?
  assert json.encode(ts_summary)? == json.encode(expected)?
  let xsh_archive = store.open(xsh_database)?
  store.save_films(xsh_archive, [film()?])?
  store.save_scan_position(xsh_archive, 2025, 41, "https://letterboxd.com/film/example/")?
  store.record_scan(xsh_archive, 2024, 0, 1)?
  let xsh_summary = read_summary(xsh_archive)?
  store.close(xsh_archive)?
  assert json.encode(xsh_summary)? == json.encode(expected)?
  assert node_store(ctx, "read", xsh_database)? == expected_text
  for table in table_names() {
    assert table_rows(ts_database, table)? == table_rows(xsh_database, table)?, table
  }
}
