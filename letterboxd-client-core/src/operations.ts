const FILM_SLUG = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/iu;

export function isFilmSlug(slug: string): boolean {
  return slug.length <= 200 && FILM_SLUG.test(slug);
}

export function filmUrlForSlug(slug: string): string {
  if (!isFilmSlug(slug)) throw new Error("Invalid Letterboxd film slug: " + slug);
  return "https://letterboxd.com/film/" + slug.toLowerCase() + "/";
}

export function filmsByEarliestReleaseUrl(year: number): string {
  if (!Number.isInteger(year) || year < 1870 || year > 3000) throw new Error("Invalid release year: " + year);
  return "https://letterboxd.com/films/year/" + year + "/by/release-earliest/";
}

export function filmsByEarliestReleaseIndexUrl(year: number, page: number, scanToken: string): string {
  if (!Number.isInteger(year) || year < 1870 || year > 3000) throw new Error("Invalid release year: " + year);
  if (!Number.isInteger(page) || page < 1) throw new Error("Invalid release index page: " + page);
  if (scanToken.trim() === "") throw new Error("Invalid empty release index scan token.");
  return "https://letterboxd.com/csi/films/films-browser-list/year/" + year + "/by/release-earliest/"
    + (page === 1 ? "" : "page/" + page + "/")
    + "?esiAllowFilters=true&scan=" + encodeURIComponent(scanToken);
}
