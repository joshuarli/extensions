import { Schema } from "effect";

export const FilmMetadataSchema = Schema.Struct({
  url: Schema.String,
  title: Schema.String,
  year: Schema.NullOr(Schema.Number),
  releaseDate: Schema.NullOr(Schema.String),
  synopsis: Schema.NullOr(Schema.String),
  genres: Schema.Array(Schema.String),
  directors: Schema.Array(Schema.String),
  cast: Schema.Array(Schema.String),
  posterUrl: Schema.NullOr(Schema.String),
  backdropUrl: Schema.NullOr(Schema.String),
});

export type FilmMetadata = typeof FilmMetadataSchema.Type;

export const ArchiveSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  year: Schema.Number,
  month: Schema.Number,
  films: Schema.Array(FilmMetadataSchema),
  updatedAt: Schema.String,
});

export type Archive = typeof ArchiveSchema.Type;

export function filmKey(url: string): string {
  const parsed = new URL(url);
  if (parsed.hostname !== "letterboxd.com") throw new Error("Film URL is outside letterboxd.com: " + url);
  const parts = parsed.pathname.split("/").filter(Boolean);
  if (parts.length !== 2 || parts[0] !== "film") throw new Error("Unrecognized Letterboxd film URL: " + url);
  return parts[1]!;
}

export function upsertFilm(films: readonly FilmMetadata[], film: FilmMetadata): readonly FilmMetadata[] {
  const key = filmKey(film.url);
  const index = films.findIndex((current) => filmKey(current.url) === key);
  if (index < 0) return [...films, film];
  return films.map((current, currentIndex) => currentIndex === index ? film : current);
}
