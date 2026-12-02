import { parseHTML } from "linkedom";
import { Schema } from "effect";
import {
  FilmMetadataSchema,
  filmKey,
  type FilmMetadata,
  type LetterboxdLink,
  type PopularReview,
} from "../../letterboxd-archive-core/src/model.ts";

const ORIGIN = "https://letterboxd.com";

export interface FilmPageInput {
  readonly html: string;
  readonly jsonText: string;
  readonly statsHtml: string | null;
  readonly histogramHtml: string | null;
  readonly capturedAt: string;
}

export interface TruncatedReview {
  readonly viewingId: string;
  readonly fullTextUrl: string;
}

export interface ParsedFilmPage {
  readonly film: FilmMetadata;
  readonly truncatedReviews: readonly TruncatedReview[];
}

export interface ReleaseIndexEntry {
  readonly href: string;
  readonly position: number;
}

export interface ReleaseIndexPage {
  readonly entries: readonly ReleaseIndexEntry[];
  readonly hasNext: boolean;
}

function documentFromHtml(html: string): Document {
  return parseHTML(html).document as unknown as Document;
}

function objectRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null;
}

function stringProperty(value: unknown, key: string): string | null {
  const property = objectRecord(value)?.[key];
  return typeof property === "string" && property.trim() !== "" ? property : null;
}

function numberProperty(value: unknown, key: string): number | null {
  const property = objectRecord(value)?.[key];
  return typeof property === "number" && Number.isFinite(property) ? property : null;
}

function values(value: unknown): readonly unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function compactWhitespace(value: string): string {
  return value.replace(/\u00a0/gu, " ").replace(/\s+/gu, " ").trim();
}

function elementText(element: Element | null | undefined): string {
  return compactWhitespace(element?.textContent ?? "");
}

function absoluteLetterboxdUrl(href: string | null): string | null {
  if (href === null || href === "") return null;
  const url = new URL(href, ORIGIN);
  if (url.origin !== ORIGIN) return null;
  return url.toString();
}

function linkedName(anchor: Element): LetterboxdLink | null {
  const url = absoluteLetterboxdUrl(anchor.getAttribute("href"));
  const name = elementText(anchor);
  return url === null || name === "" ? null : { name, url };
}

function linkedNames(section: Element | null | undefined): LetterboxdLink[] {
  if (!section) return [];
  return Array.from(section.querySelectorAll("a[href]")).flatMap((anchor) => {
    const link = linkedName(anchor);
    return link === null ? [] : [link];
  });
}

function proseText(element: Element): string {
  const parts: string[] = [];
  const append = (value: string): void => { parts.push(value); };
  const walk = (node: Node): void => {
    if (node.nodeType === 3) {
      append(node.nodeValue ?? "");
      return;
    }
    if (node.nodeType !== 1) return;
    const child = node as Element;
    const tag = child.tagName.toLowerCase();
    if (tag === "br") {
      append("\n");
      return;
    }
    for (const grandchild of Array.from(child.childNodes)) walk(grandchild);
    if (["p", "div", "blockquote", "li", "ul", "ol"].includes(tag)) append("\n\n");
  };
  for (const child of Array.from(element.childNodes)) walk(child);
  return parts.join("")
    .replace(/\u00a0/gu, " ")
    .replace(/[ \t]+\n/gu, "\n")
    .replace(/\n[ \t]+/gu, "\n")
    .replace(/[ \t]{2,}/gu, " ")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

function parseJsonLd(document: Document): Record<string, unknown> {
  const records = Array.from(document.querySelectorAll('script[type="application/ld+json"]')).flatMap((script) => {
    const text = (script.textContent ?? "")
      .replace(/^\s*\/\*\s*<!\[CDATA\[\s*\*\/\s*/u, "")
      .replace(/\s*\/\*\s*\]\]>\s*\*\/\s*$/u, "");
    if (text.trim() === "") return [];
    const parsed: unknown = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed;
    const graph = objectRecord(parsed)?.["@graph"];
    return Array.isArray(graph) ? graph : [parsed];
  }).flatMap((entry) => {
    const record = objectRecord(entry);
    return record === null ? [] : [record];
  });
  return records.find((entry) => {
    const type = entry["@type"];
    return type === "Movie" || Array.isArray(type) && type.includes("Movie");
  }) ?? {};
}

function peopleFromJsonLd(source: unknown): LetterboxdLink[] {
  return values(source).flatMap((entry) => {
    const name = typeof entry === "string" ? entry : stringProperty(entry, "name");
    const sameAs = objectRecord(entry)?.["sameAs"];
    const url = typeof sameAs === "string" ? absoluteLetterboxdUrl(sameAs) : null;
    return name === null || url === null ? [] : [{ name, url }];
  });
}

function panelSections(panel: Element | null): readonly { readonly heading: string; readonly body: Element }[] {
  if (panel === null) return [];
  const children = Array.from(panel.children);
  return children.flatMap((child, index) => {
    if (child.tagName.toLowerCase() !== "h3") return [];
    const body = children[index + 1];
    if (!body || body.tagName.toLowerCase() === "h3") return [];
    const heading = elementText(child.querySelector(".crewrole.-full") ?? child.querySelector("span") ?? child);
    return heading === "" ? [] : [{ heading, body }];
  });
}

function detailSection(panel: Element | null, names: readonly string[]): Element | null {
  const lower = new Set(names.map((name) => name.toLowerCase()));
  return panelSections(panel).find((section) => lower.has(section.heading.toLowerCase()))?.body ?? null;
}

function parseDateText(value: string): string | null {
  const match = /^(\d{1,2}) ([A-Z][a-z]{2}) (\d{4})$/u.exec(value);
  if (!match) return null;
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].indexOf(match[2]!);
  if (month < 0) return null;
  const year = Number(match[3]);
  const day = Number(match[1]);
  const date = new Date(Date.UTC(year, month, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

function parseReleases(panel: Element | null): FilmMetadata["releases"] {
  if (panel === null) return [];
  const children = Array.from(panel.children);
  const releases: { date: string; type: string; countries: { name: string; certification: string | null; note: string | null }[] }[] = [];
  for (const [index, child] of children.entries()) {
    if (!child.classList.contains("release-table-title")) continue;
    const type = elementText(child);
    const table = children[index + 1];
    if (!table || !table.classList.contains("release-table")) continue;
    for (const item of Array.from(table.children).filter((entry) => entry.classList.contains("listitem"))) {
      const date = parseDateText(elementText(item.querySelector(".date")));
      if (date === null) continue;
      const countries = Array.from(item.querySelectorAll(".release-country")).map((country) => ({
        name: elementText(country.querySelector(".name")),
        certification: elementText(country.querySelector(".release-certification-badge .label")) || null,
        note: elementText(country.querySelector(".release-note")) || null,
      })).filter((country) => country.name !== "");
      releases.push({ date, type, countries });
    }
  }
  return releases;
}

function parseCount(value: string | null): number | null {
  if (value === null) return null;
  const compact = value.replace(/\u00a0/gu, " ");
  const abbreviated = /([\d,.]+)([KMB])\b/iu.exec(compact);
  const match = abbreviated ?? /([\d,.]+)/u.exec(compact);
  if (!match) return null;
  const number = Number(match[1]!.replace(/,/gu, ""));
  if (!Number.isFinite(number)) return null;
  const scale = abbreviated?.[2]?.toUpperCase() === "K" ? 1_000
    : abbreviated?.[2]?.toUpperCase() === "M" ? 1_000_000
    : abbreviated?.[2]?.toUpperCase() === "B" ? 1_000_000_000
    : 1;
  return Math.round(number * scale);
}

function parseStatistics(html: string | null): FilmMetadata["statistics"] {
  if (html === null) return null;
  const document = documentFromHtml(html);
  const statistic = (className: string): number | null => {
    const label = document.querySelector(".production-statistic." + className)?.getAttribute("aria-label") ?? null;
    return parseCount(label);
  };
  return {
    watched: statistic("-watches"),
    listed: statistic("-lists"),
    liked: statistic("-likes"),
  };
}

function parseDistribution(html: string | null): number[] {
  if (html === null) return [];
  const document = documentFromHtml(html);
  const counts = Array.from(document.querySelectorAll(".rating-histogram .barcolumn[title]")).map((bar) => {
    const title = bar.getAttribute("title");
    if (title !== null && /^No\s+/u.test(title)) return 0;
    const count = parseCount(title);
    if (count === null) throw new Error("Letterboxd returned an unreadable rating histogram count.");
    return count;
  });
  if (counts.length !== 0 && counts.length !== 10) {
    throw new Error("Letterboxd returned " + counts.length + " rating histogram buckets instead of 10.");
  }
  return counts;
}

function parseDurationMinutes(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = /^PT(?:(\d+)H)?(?:(\d+)M)?/u.exec(value);
  if (!match) return null;
  return Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0);
}

function parseStarRating(label: string | null): number | null {
  if (label === null) return null;
  const stars = [...label].filter((character) => character === "★").length;
  const half = label.includes("½") ? 0.5 : 0;
  return stars + half;
}

function parseReviews(document: Document): { readonly reviews: PopularReview[]; readonly truncated: TruncatedReview[] } {
  const reviews: PopularReview[] = [];
  const truncated: TruncatedReview[] = [];
  const articles = Array.from(document.querySelectorAll("section.js-popular-reviews article.production-viewing"));
  for (const [index, article] of articles.entries()) {
    const viewingId = article.getAttribute("data-viewing-id");
    const username = article.getAttribute("data-person");
    if (viewingId === null || username === null) throw new Error("Letterboxd popular review is missing its viewing or author identifier.");
    const authorAnchor = article.querySelector("a.avatar");
    const authorUrl = absoluteLetterboxdUrl(authorAnchor?.getAttribute("href") ?? null) ?? ORIGIN + "/" + username + "/";
    const context = article.querySelector(".attribution-detail a.context");
    const reviewUrl = absoluteLetterboxdUrl(context?.getAttribute("href") ?? null);
    if (reviewUrl === null) throw new Error("Letterboxd popular review is missing its review URL: " + viewingId);
    const body = article.querySelector(".js-review-body");
    if (body === null) throw new Error("Letterboxd popular review is missing its body: " + viewingId);
    const bodyText = proseText(body);
    const fullTextUrl = body.getAttribute("data-full-text-url");
    if (bodyText.trimEnd().endsWith("…") && fullTextUrl !== null) {
      truncated.push({ viewingId, fullTextUrl });
    }
    const commentText = elementText(article.querySelector('a[href$="#comments"] .label'));
    reviews.push({
      rank: index + 1,
      viewingId,
      url: reviewUrl,
      author: {
        username,
        displayName: elementText(article.querySelector(".displayname")) || username,
        url: authorUrl,
        avatarUrl: article.querySelector("a.avatar img")?.getAttribute("src") ?? null,
      },
      rating: parseStarRating(article.querySelector(".inline-rating svg")?.getAttribute("aria-label") ?? null),
      bodyText,
      bodyHtml: body.innerHTML.trim(),
      language: body.getAttribute("lang"),
      containsSpoilers: article.querySelector(".js-spoiler-container") !== null,
      likeCount: Number(article.querySelector(".like-link-target")?.getAttribute("data-count") ?? 0),
      commentCount: parseCount(commentText) ?? 0,
    });
  }
  return { reviews, truncated };
}

function artworkUrl(value: string | null): string | null {
  if (value === null || value === "") return null;
  const url = new URL(value, ORIGIN);
  if (url.protocol !== "https:") throw new Error("Letterboxd returned a non-HTTPS artwork URL.");
  return url.toString();
}

function imageFromJsonLd(value: unknown): string | null {
  if (typeof value === "string") return value;
  for (const entry of values(value)) {
    const url = stringProperty(entry, "url");
    if (url !== null) return url;
  }
  return null;
}

function parseJsonPayload(jsonText: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(jsonText);
  const record = objectRecord(parsed);
  if (record === null) throw new Error("Letterboxd film JSON did not contain an object.");
  return record;
}

export function parseFilmPage(input: FilmPageInput): ParsedFilmPage {
  const document = documentFromHtml(input.html);
  const canonicalHref = document.querySelector('link[rel="canonical"]')?.getAttribute("href");
  const jsonLd = parseJsonLd(document);
  const json = parseJsonPayload(input.jsonText);
  const canonical = absoluteLetterboxdUrl(canonicalHref ?? stringProperty(jsonLd, "url"))
    ?? (typeof json["url"] === "string" ? absoluteLetterboxdUrl(json["url"]) : null);
  if (canonical === null || !/^https:\/\/letterboxd\.com\/film\/[^/]+\/$/u.test(canonical)) {
    throw new Error("Letterboxd film page has no valid canonical film URL.");
  }
  const slug = filmKey(canonical);
  const details = document.querySelector("#tab-panel-details");
  const genresPanel = document.querySelector("#tab-panel-genres");
  const crewPanel = document.querySelector("#tab-panel-crew");
  const crew = panelSections(crewPanel).map((section) => ({
    role: section.heading,
    people: linkedNames(section.body),
  })).filter((credit) => credit.people.length > 0);
  const directorCredit = crew.find((credit) => credit.role === "Director" || credit.role === "Directors");
  const directors = directorCredit?.people.length ? directorCredit.people : peopleFromJsonLd(jsonLd["director"]);
  const studios = linkedNames(detailSection(details, ["Studio", "Studios"]));
  const countries = linkedNames(detailSection(details, ["Country", "Countries"]));
  const primaryLanguages = linkedNames(detailSection(details, ["Language", "Primary Language"]));
  const spokenLanguages = linkedNames(detailSection(details, ["Spoken Languages", "Spoken Language"]));
  const alternativeText = elementText(detailSection(details, ["Alternative Titles", "Alternative Title"])?.querySelector("p")
    ?? detailSection(details, ["Alternative Titles", "Alternative Title"]));
  const genresSection = detailSection(genresPanel, ["Genres", "Genre"]);
  const themesSection = detailSection(genresPanel, ["Themes", "Theme"]);
  const genres = linkedNames(genresSection).filter((link) => link.url.includes("/films/genre/")).map((link) => link.name);
  const themes = linkedNames(themesSection).filter((link) => link.url.includes("/films/theme/") || link.url.includes("/films/mini-theme/"));
  const cast = Array.from(document.querySelectorAll("#tab-panel-cast .cast-list > a[href]")).flatMap((anchor) => {
    const person = linkedName(anchor);
    if (person === null) return [];
    const character = compactWhitespace(anchor.getAttribute("title") ?? "");
    return [{ ...person, character: character === "" ? null : character }];
  });
  const releases = parseReleases(document.querySelector("#tab-panel-releases-by-date"));
  const releaseDates = releases.map((release) => release.date);
  const schemaDate = stringProperty(jsonLd, "dateCreated") ?? stringProperty(jsonLd, "datePublished");
  if (schemaDate !== null && /^\d{4}-\d{2}-\d{2}$/u.test(schemaDate)) releaseDates.push(schemaDate);
  const releaseDate = releaseDates.length === 0 ? null : releaseDates.reduce((minimum, date) => date < minimum ? date : minimum);
  const imdbHref = document.querySelector('a[data-track-action="IMDb"]')?.getAttribute("href") ?? null;
  const imdb = imdbHref === null ? null : /(?:^|\/)tt\d+/u.exec(imdbHref)?.[0].replace(/^\//u, "") ?? null;
  const tmdbHref = document.querySelector('a[data-track-action="TMDB"]')?.getAttribute("href") ?? null;
  const tmdbMatch = tmdbHref === null ? null : /themoviedb\.org\/(movie|tv)\/(\d+)/u.exec(tmdbHref);
  const aggregate = objectRecord(jsonLd["aggregateRating"]);
  const backdrop = document.querySelector("#backdrop");
  const meta = (name: string): string | null => document.querySelector(`meta[property="${name}"]`)?.getAttribute("content") ?? null;
  const reviews = parseReviews(document);
  const title = stringProperty(jsonLd, "name") ?? stringProperty(json, "name") ?? meta("og:title");
  if (title === null) throw new Error("Letterboxd film page has no movie title: " + canonical);
  const letterboxdId = numberProperty(json, "id");
  const film = Schema.decodeUnknownSync(FilmMetadataSchema)({
    url: canonical,
    capturedAt: input.capturedAt,
    ids: {
      letterboxd: letterboxdId,
      letterboxdLid: stringProperty(json, "lid"),
      slug,
      imdb,
      tmdb: tmdbMatch === null ? null : Number(tmdbMatch[2]),
      tmdbType: tmdbMatch === null ? null : tmdbMatch[1] as "movie" | "tv",
    },
    title,
    originalTitle: stringProperty(json, "originalName"),
    year: numberProperty(json, "releaseYear") ?? (schemaDate === null ? null : Number(schemaDate.slice(0, 4))),
    tagline: elementText(document.querySelector(".production-synopsis .tagline")) || null,
    synopsis: stringProperty(jsonLd, "description") ?? meta("og:description"),
    runtimeMinutes: numberProperty(json, "runTime") ?? parseDurationMinutes(jsonLd["duration"]),
    releaseDate,
    genres: genres.length > 0 ? genres : values(jsonLd["genre"]).flatMap((entry) => typeof entry === "string" ? [entry] : []),
    themes,
    studios: studios.length > 0 ? studios : peopleFromJsonLd(jsonLd["productionCompany"]),
    countries,
    primaryLanguage: primaryLanguages[0] ?? null,
    spokenLanguages,
    alternativeTitles: alternativeText === "" ? [] : alternativeText.split(",").map((title) => title.trim()).filter((title) => title !== ""),
    directors,
    cast,
    crew,
    releases,
    artwork: {
      posterUrl: artworkUrl(imageFromJsonLd(jsonLd["image"]) ?? meta("og:image")),
      backdropUrl: artworkUrl(backdrop?.getAttribute("data-backdrop") ?? null),
      backdrop2xUrl: artworkUrl(backdrop?.getAttribute("data-backdrop2x") ?? null),
    },
    ratings: aggregate === null && input.histogramHtml === null ? null : {
      value: numberProperty(aggregate, "ratingValue"),
      count: numberProperty(aggregate, "ratingCount"),
      reviewCount: numberProperty(aggregate, "reviewCount"),
      fansDisplay: elementText(document.querySelector(".ratings-histogram-chart .section-accessories .accessory")) || null,
      distribution: parseDistribution(input.histogramHtml),
    },
    statistics: parseStatistics(input.statsHtml),
    popularReviews: reviews.reviews,
  });
  return { film, truncatedReviews: reviews.truncated };
}

export function parseFullReviewText(html: string): { readonly bodyText: string; readonly bodyHtml: string } {
  const document = documentFromHtml("<div id=\"review-body\">" + html + "</div>");
  const body = document.querySelector("#review-body");
  if (body === null || proseText(body) === "") throw new Error("Letterboxd full review text was empty.");
  return { bodyText: proseText(body), bodyHtml: body.innerHTML.trim() };
}

export function assertCompleteReleaseIndexPage(page: ReleaseIndexPage, pageNumber: number): void {
  if (page.entries.length === 0) throw new Error("Letterboxd release index page " + pageNumber + " returned no films.");
  if (page.hasNext && page.entries.length !== 72) {
    throw new Error("Letterboxd release index page " + pageNumber + " returned " + page.entries.length + " films instead of 72 before the final page.");
  }
}

export function parseReleaseIndexPage(html: string): ReleaseIndexPage {
  const document = documentFromHtml(html);
  const entries = Array.from(document.querySelectorAll("[data-item-link^='/film/'], [data-item-link^=\"/film/\"]")).flatMap((element, index) => {
    const href = element.getAttribute("data-item-link");
    if (href === null) return [];
    const url = absoluteLetterboxdUrl(href);
    return url === null ? [] : [{ href: url, position: index + 1 }];
  });
  return {
    entries,
    hasNext: document.querySelector("li.paginate-next a, a.next") !== null,
  };
}
