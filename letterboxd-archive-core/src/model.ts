import { Schema } from "effect";

const NullableString = Schema.Union([Schema.String, Schema.Null]);
const NullableNumber = Schema.Union([Schema.Number, Schema.Null]);

export const LetterboxdLinkSchema = Schema.Struct({
  name: Schema.String,
  url: Schema.String,
});

export type LetterboxdLink = typeof LetterboxdLinkSchema.Type;

export const CastMemberSchema = Schema.Struct({
  name: Schema.String,
  url: Schema.String,
  character: NullableString,
});

export type CastMember = typeof CastMemberSchema.Type;

export const CrewCreditSchema = Schema.Struct({
  role: Schema.String,
  people: Schema.Array(LetterboxdLinkSchema),
});

export type CrewCredit = typeof CrewCreditSchema.Type;

export const ReleaseCountrySchema = Schema.Struct({
  name: Schema.String,
  certification: NullableString,
  note: NullableString,
});

export const ReleaseSchema = Schema.Struct({
  date: Schema.String,
  type: Schema.String,
  countries: Schema.Array(ReleaseCountrySchema),
});

export type Release = typeof ReleaseSchema.Type;

export const FilmIdsSchema = Schema.Struct({
  letterboxd: NullableNumber,
  letterboxdLid: NullableString,
  slug: Schema.String,
  imdb: NullableString,
  tmdb: NullableNumber,
  tmdbType: Schema.Union([Schema.Literal("movie"), Schema.Literal("tv"), Schema.Null]),
});

export const ArtworkSchema = Schema.Struct({
  posterUrl: NullableString,
  backdropUrl: NullableString,
  backdrop2xUrl: NullableString,
});

export const RatingsSchema = Schema.Struct({
  value: NullableNumber,
  count: NullableNumber,
  reviewCount: NullableNumber,
  fansDisplay: NullableString,
  distribution: Schema.Array(Schema.Number),
});

export const StatisticsSchema = Schema.Struct({
  watched: NullableNumber,
  listed: NullableNumber,
  liked: NullableNumber,
});

export const ReviewAuthorSchema = Schema.Struct({
  username: Schema.String,
  displayName: Schema.String,
  url: Schema.String,
  avatarUrl: NullableString,
});

export const PopularReviewSchema = Schema.Struct({
  rank: Schema.Number,
  viewingId: Schema.String,
  url: Schema.String,
  author: ReviewAuthorSchema,
  rating: NullableNumber,
  bodyText: Schema.String,
  bodyHtml: Schema.String,
  language: NullableString,
  containsSpoilers: Schema.Boolean,
  likeCount: Schema.Number,
  commentCount: Schema.Number,
});

export type PopularReview = typeof PopularReviewSchema.Type;

export const FilmMetadataSchema = Schema.Struct({
  url: Schema.String,
  capturedAt: Schema.String,
  ids: FilmIdsSchema,
  title: Schema.String,
  originalTitle: NullableString,
  year: NullableNumber,
  tagline: NullableString,
  synopsis: NullableString,
  runtimeMinutes: NullableNumber,
  releaseDate: NullableString,
  genres: Schema.Array(Schema.String),
  themes: Schema.Array(LetterboxdLinkSchema),
  studios: Schema.Array(LetterboxdLinkSchema),
  countries: Schema.Array(LetterboxdLinkSchema),
  primaryLanguage: Schema.Union([LetterboxdLinkSchema, Schema.Null]),
  spokenLanguages: Schema.Array(LetterboxdLinkSchema),
  alternativeTitles: Schema.Array(Schema.String),
  directors: Schema.Array(LetterboxdLinkSchema),
  cast: Schema.Array(CastMemberSchema),
  crew: Schema.Array(CrewCreditSchema),
  releases: Schema.Array(ReleaseSchema),
  artwork: ArtworkSchema,
  ratings: Schema.Union([RatingsSchema, Schema.Null]),
  statistics: Schema.Union([StatisticsSchema, Schema.Null]),
  popularReviews: Schema.Array(PopularReviewSchema),
});

export type FilmMetadata = typeof FilmMetadataSchema.Type;

export const ArchiveSchema = Schema.Struct({
  schemaVersion: Schema.Literal(2),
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
