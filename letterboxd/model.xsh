##! Letterboxd archive record types and stored row shapes.

## A name and its absolute Letterboxd URL.
export type LetterboxdLink = {name: Str, url: Str}
## A cast member and the character they played.
export type CastMember = {name: Str, url: Str, character: Str?}
## One crew role with its people in display order.
export type CrewCredit = {role: Str, people: List[LetterboxdLink]}
## One country row within a release date.
export type ReleaseCountry = {name: Str, certification: Str?, note: Str?}
## One release row with its grouped countries.
export type Release = {date: Str, type: Str, countries: List[ReleaseCountry]}
## Film identifiers.
export type FilmIds = {letterboxd: Int, slug: Str, imdb: Str?, tmdb: Int?, tmdbType: Str?}
## Poster and backdrop URLs.
export type Artwork = {posterUrl: Str?, backdropUrl: Str?}
## Aggregate rating and its ten histogram buckets.
export type Ratings = {value: Any, count: Int?, reviewCount: Int?, distribution: List[Int]}
## Public production statistics.
export type Statistics = {watched: Int?, listed: Int?, liked: Int?}
## One popular review card as stored.
export type PopularReview = {rank: Int, viewingId: Str, authorUsername: Str, authorDisplayName: Str, rating: Any, bodyHtml: Str, language: Str?, containsSpoilers: Bool, likeCount: Int, commentCount: Int}
## Complete metadata for one film.
export type FilmMetadata = {
  capturedAt: Str,
  ids: FilmIds,
  title: Str,
  originalTitle: Str?,
  year: Int?,
  tagline: Str?,
  synopsis: Str?,
  runtimeMinutes: Int?,
  releaseDate: Str?,
  genres: List[Str],
  themes: List[Str],
  studios: List[Str],
  countries: List[Str],
  primaryLanguage: Str?,
  spokenLanguages: List[Str],
  alternativeTitles: List[Str],
  cast: List[CastMember],
  crew: List[CrewCredit],
  releases: List[Release],
  artwork: Artwork,
  ratings: Ratings?,
  statistics: Statistics?,
  popularReviews: List[PopularReview],
}
## One review whose body was cut off on the film page.
export type TruncatedReview = {viewingId: Str, fullTextUrl: Str}
## Film page inputs.
export type FilmPageInput = {html: Str, jsonText: Str, statsHtml: Str?, histogramHtml: Str?, capturedAt: Str}
## A film page parse result.
export type ParsedFilmPage = {film: FilmMetadata, truncatedReviews: List[TruncatedReview]}
## One film entry in the release index fragment.
export type ReleaseIndexEntry = {href: Str, position: Int}
## One release index fragment.
export type ReleaseIndexPage = {entries: List[ReleaseIndexEntry], hasNext: Bool}
## One fetched text response.
export type FetchedText = {status: Int, url: Str, cfMitigated: Str?, text: Str}
## One film page result returned by page.js.
export type FilmPageResult = {url: Str, kind: Str, film: FilmMetadata?, error: Str?, challengeUrl: Str?, notes: List[Str]}
## One release index page result returned by page.js.
export type IndexPageResult = {url: Str, kind: Str, page: ReleaseIndexPage?, error: Str?, challengeUrl: Str?, notes: List[Str]}
## Whether a challenge page has cleared in the hidden tab.
export type ChallengeState = {clear: Bool}
## A full review text fragment.
export type FullReview = {bodyHtml: Str}
## A review row with its body decoded.
export type StoredReview = {viewingId: Str, rank: Int, authorUsername: Str, authorDisplayName: Str, ratingHalves: Int?, bodyHtml: Str, language: Str?, containsSpoilers: Bool, likeCount: Int, commentCount: Int}
## Expanded artwork URLs.
export type StoredArtwork = {posterUrl: Str?, backdropUrl: Str?}
## A release row with dictionary fields expanded.
export type StoredRelease = {date: Str, type: Str, country: Str?, certification: Str?, note: Str?}
## A cast row with its character name expanded.
export type StoredCastMember = {position: Int, personPath: Str, personName: Str, character: Str?}
## A saved scan position.
export type ScanPosition = {lastPage: Int, lastHref: Str}
