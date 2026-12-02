export function filmsByEarliestReleaseUrl(year: number): string {
  if (!Number.isInteger(year) || year < 1870 || year > 3000) throw new Error("Invalid release year: " + year);
  return "https://letterboxd.com/films/year/" + year + "/by/release-earliest/";
}

export function filmsByEarliestReleaseIndexUrl(year: number, page: number): string {
  if (!Number.isInteger(year) || year < 1870 || year > 3000) throw new Error("Invalid release year: " + year);
  if (!Number.isInteger(page) || page < 1) throw new Error("Invalid release index page: " + page);
  return "https://letterboxd.com/csi/films/films-browser-list/year/" + year + "/by/release-earliest/"
    + (page === 1 ? "" : "page/" + page + "/")
    + "?esiAllowFilters=true";
}
