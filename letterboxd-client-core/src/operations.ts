export function filmsByEarliestReleaseUrl(year: number): string {
  if (!Number.isInteger(year) || year < 1870 || year > 3000) throw new Error("Invalid release year: " + year);
  return "https://letterboxd.com/films/year/" + year + "/by/release-earliest/";
}
