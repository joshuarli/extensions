import { chromium, type APIResponse, type Browser, type BrowserContext, type Page } from "playwright";
import { Schema } from "effect";
import { FilmMetadataSchema, type FilmMetadata } from "../../letterboxd-archive-core/src/model.ts";
import { filmsByEarliestReleaseUrl } from "./operations.ts";

export interface LetterboxdClientOptions {
  readonly cdpUrl?: string | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly onStatus?: ((message: string) => void) | undefined;
  readonly pageDelayMs?: number | undefined;
  readonly knownReleaseDates?: ReadonlyMap<string, string> | undefined;
}

export interface LetterboxdClient {
  filmsForMonth(year: number, month: number): AsyncGenerator<FilmMetadata>;
  close(): Promise<void>;
}

interface FilmLink {
  readonly href: string;
}

const FilmPageDataSchema = Schema.Struct({
  canonical: Schema.String,
  jsonLd: Schema.Array(Schema.Unknown),
  title: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
  releaseDateText: Schema.NullOr(Schema.String),
  posterUrl: Schema.NullOr(Schema.String),
  backdropUrl: Schema.NullOr(Schema.String),
});

type FilmPageData = typeof FilmPageDataSchema.Type;

const ORIGIN = "https://letterboxd.com";
const DEFAULT_CDP_URL = "http://127.0.0.1:9222";
const FILM_TILE_LINK = '.poster-list .film-poster a[href^="/film/"]';

function objectRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null;
}

function stringProperty(value: unknown, key: string): string | null {
  const property = objectRecord(value)?.[key];
  return typeof property === "string" ? property : null;
}

function artworkUrl(value: string | null): string | null {
  if (value === null) return null;
  const url = new URL(value, ORIGIN);
  if (url.protocol !== "https:") throw new Error("Letterboxd returned a non-HTTPS artwork URL.");
  return url.toString();
}

function releaseDateFromText(value: string | null): string | null {
  if (value === null) return null;
  const match = /^(\d{1,2}) ([A-Z][a-z]{2}) (\d{4})$/u.exec(value);
  if (!match) throw new Error("Letterboxd returned an unrecognized release date: " + value);
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].indexOf(match[2]!);
  if (month < 0) throw new Error("Letterboxd returned an unrecognized release month: " + match[2]);
  const year = Number(match[3]);
  const day = Number(match[1]);
  const date = new Date(Date.UTC(year, month, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day) {
    throw new Error("Letterboxd returned an invalid release date: " + value);
  }
  return date.toISOString().slice(0, 10);
}

function assertRunning(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException("Stopped", "AbortError");
}

function checkResponse(response: Pick<APIResponse, "headers" | "status" | "url">, html: string): void {
  if (response.headers()["cf-mitigated"] === "challenge"
    || /<title>\s*(?:just a moment|checking your browser)|id=["'](?:challenge-form|cf-challenge-running)["']/iu.test(html)) {
    throw new Error("Letterboxd returned a Cloudflare challenge. Open the public site in the attached browser and retry.");
  }
  const target = new URL(response.url());
  if (target.origin !== ORIGIN) throw new Error("Letterboxd redirected outside " + ORIGIN + ": " + target.origin);
  if (/\/(?:sign-in|login)\/?$/u.test(target.pathname)) {
    throw new Error("Letterboxd redirected to sign-in for a public page. Sign-in is required for this route.");
  }
  const status = response.status();
  if (status < 200 || status >= 300) throw new Error("Letterboxd returned HTTP " + status + " for " + target);
}

async function navigate(
  page: Page,
  url: string,
  signal: AbortSignal,
  onStatus: LetterboxdClientOptions["onStatus"],
): Promise<void> {
  assertRunning(signal);
  const target = new URL(url);
  if (target.hostname !== "letterboxd.com" || target.protocol !== "https:") {
    throw new Error("Refusing to navigate outside https://letterboxd.com: " + url);
  }
  const stopNavigation = (): void => {
    void page.close().then(undefined, (error: unknown) => {
      onStatus?.("Could not close the Letterboxd page after interruption: " + String(error));
    });
  };
  signal.addEventListener("abort", stopNavigation, { once: true });
  try {
    const response = await page.goto(target.toString(), { waitUntil: "domcontentloaded", timeout: 30_000 });
    assertRunning(signal);
    if (response === null) throw new Error("Letterboxd navigation returned no response: " + url);
    checkResponse(response, await page.content());
    await page.locator(FILM_TILE_LINK).first().waitFor({ state: "attached", timeout: 15_000 });
  } finally {
    signal.removeEventListener("abort", stopNavigation);
  }
}

function parseFilm(value: FilmPageData): FilmMetadata {
  const canonical = new URL(value.canonical);
  if (canonical.origin !== ORIGIN || !/^\/film\/[^/]+\/$/u.test(canonical.pathname)) {
    throw new Error("Letterboxd returned an invalid canonical film URL: " + value.canonical);
  }
  const records = value.jsonLd.flatMap((entry) => {
    const record = objectRecord(entry);
    return record === null ? [] : [record];
  });
  const schema = records.find((entry) => {
    const type = entry["@type"];
    return type === "Movie" || Array.isArray(type) && type.includes("Movie");
  }) ?? {};
  const names = (source: unknown): string[] => {
    const entries = Array.isArray(source) ? source : source === undefined ? [] : [source];
    return entries.flatMap((entry) => {
      if (typeof entry === "string") return [entry];
      const name = stringProperty(entry, "name");
      return name === null ? [] : [name];
    });
  };
  const image = schema["image"];
  const imageUrl = typeof image === "string" ? image
    : Array.isArray(image) ? image.map((item) => typeof item === "string" ? item : stringProperty(item, "url"))
      .find((item): item is string => item !== null) ?? null
    : stringProperty(image, "url");
  const yearValue = schema["dateCreated"] ?? schema["datePublished"];
  const yearText = typeof yearValue === "string" ? yearValue.slice(0, 4) : null;
  const year = yearText !== null && /^\d{4}$/u.test(yearText) ? Number(yearText) : null;
  const releaseDate = typeof yearValue === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(yearValue)
    ? yearValue
    : releaseDateFromText(value.releaseDateText);
  const title = typeof schema["name"] === "string" ? schema["name"] : value.title;
  if (!title) throw new Error("Letterboxd film page has no movie title: " + value.canonical);
  return Schema.decodeUnknownSync(FilmMetadataSchema)({
    url: value.canonical,
    title,
    year,
    releaseDate,
    synopsis: typeof schema["description"] === "string" ? schema["description"] : value.description,
    genres: names(schema["genre"]),
    directors: names(schema["director"]),
    cast: names(schema["actor"]),
    posterUrl: artworkUrl(imageUrl ?? value.posterUrl),
    backdropUrl: artworkUrl(value.backdropUrl),
  });
}

async function readFilm(
  context: BrowserContext,
  page: Page,
  url: string,
  signal: AbortSignal,
): Promise<FilmMetadata> {
  assertRunning(signal);
  const response = await context.request.get(url, { timeout: 30_000 });
  let html: string;
  let baseUrl: string;
  try {
    html = await response.text();
    checkResponse(response, html);
    baseUrl = response.url();
  } finally {
    await response.dispose();
  }
  assertRunning(signal);
  const data = await page.evaluate(({ html: source, baseUrl }) => {
    const template = document.createElement("template");
    template.innerHTML = source;
    const content = template.content;
    const parseScript = (script: HTMLScriptElement): unknown[] => {
      const text = (script.textContent ?? "")
        .replace(/^\s*\/\*\s*<!\[CDATA\[\s*\*\/\s*/u, "")
        .replace(/\s*\/\*\s*\]\]>\s*\*\/\s*$/u, "");
      const parsed: unknown = JSON.parse(text);
      if (Array.isArray(parsed)) return parsed;
      if (typeof parsed === "object" && parsed !== null && "@graph" in parsed && Array.isArray(parsed["@graph"])) {
        return Array.from(parsed["@graph"]);
      }
      return [parsed];
    };
    const all = Array.from(content.querySelectorAll<HTMLScriptElement>('script[type="application/ld+json"]')).flatMap(parseScript);
    const byMeta = (name: string): string | null => content.querySelector<HTMLMetaElement>(`meta[property="${name}"]`)?.content ?? null;
    const canonicalHref = content.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.getAttribute("href");
    const canonical = canonicalHref === null || canonicalHref === undefined ? baseUrl : new URL(canonicalHref, baseUrl).toString();
    const releaseDateText = content.querySelector<HTMLElement>("#tab-panel-releases-by-date .date")?.textContent?.trim() ?? null;
    const backdropElement = content.querySelector<HTMLElement>("#backdrop[data-backdrop]");
    const backdrop = backdropElement?.dataset["backdrop"]
      ?? content.querySelector<HTMLImageElement>(".backdrop-container img")?.getAttribute("src")
      ?? null;
    return {
      canonical,
      jsonLd: all,
      title: byMeta("og:title"),
      description: byMeta("og:description"),
      releaseDateText,
      posterUrl: byMeta("og:image"),
      backdropUrl: backdrop,
    };
  }, { html, baseUrl });
  return parseFilm(Schema.decodeUnknownSync(FilmPageDataSchema)(data));
}

async function readFilmLinks(page: Page): Promise<{ readonly films: readonly FilmLink[]; readonly next: string | null }> {
  return page.evaluate((selector) => {
    const films = Array.from(document.querySelectorAll<HTMLAnchorElement>(selector))
      .map((anchor) => ({ href: anchor.href }))
      .filter((link) => {
        const url = new URL(link.href);
        return url.hostname === "letterboxd.com" && /^\/film\/[^/]+\/$/u.test(url.pathname);
      });
    const next = document.querySelector<HTMLAnchorElement>("li.paginate-next a, a.next")?.href ?? null;
    return { films, next };
  }, FILM_TILE_LINK);
}

async function pause(ms: number, signal: AbortSignal): Promise<void> {
  assertRunning(signal);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(); }, ms);
    const stop = (): void => { clearTimeout(timer); reject(new DOMException("Stopped", "AbortError")); };
    signal.addEventListener("abort", stop, { once: true });
  });
}

export async function connectLetterboxd(options: LetterboxdClientOptions = {}): Promise<LetterboxdClient> {
  const cdpUrl = options.cdpUrl ?? process.env["LETTERBOXD_CDP_URL"] ?? DEFAULT_CDP_URL;
  const signal = options.signal ?? new AbortController().signal;
  assertRunning(signal);
  const browser: Browser = await chromium.connectOverCDP(cdpUrl, { timeout: 15_000 });
  const context = browser.contexts()[0];
  if (!context) {
    await browser.close();
    throw new Error("The browser at " + cdpUrl + " has no page context.");
  }
  let page: Page;
  try {
    page = await context.newPage();
    try {
      await page.route("**/*", async (route) => {
        const type = route.request().resourceType();
        if (type === "image" || type === "media" || type === "font" || type === "stylesheet") {
          await route.abort("blockedbyclient");
        } else {
          await route.continue();
        }
      });
    } catch (error) {
      await page.close().catch((cleanupError: unknown) => {
        options.onStatus?.("Could not close the Letterboxd page after setup failed: " + String(cleanupError));
      });
      throw error;
    }
  } catch (error) {
    await browser.close().catch((cleanupError: unknown) => {
      options.onStatus?.("Could not close the CDP connection after setup failed: " + String(cleanupError));
    });
    throw error;
  }
  const delayMs = options.pageDelayMs ?? 800;
  return {
    async *filmsForMonth(year, month) {
      let current: string | null = filmsByEarliestReleaseUrl(year);
      const visitedPages = new Set<string>();
      const visitedFilms = new Set<string>();
      const monthStart = year + "-" + String(month).padStart(2, "0") + "-01";
      const afterMonth = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
      let matched = 0;
      let finishedMonth = false;
      while (current !== null) {
        assertRunning(signal);
        const listUrl = new URL(current, ORIGIN).toString();
        if (visitedPages.has(listUrl)) throw new Error("Letterboxd repeated a release-list page: " + listUrl);
        visitedPages.add(listUrl);
        await navigate(page, listUrl, signal, options.onStatus);
        const listing = await readFilmLinks(page);
        if (listing.films.length === 0) throw new Error("Letterboxd release list is empty or its film tiles changed: " + listUrl);
        for (const { href } of listing.films) {
          const canonical = new URL(href).toString();
          if (visitedFilms.has(canonical)) continue;
          visitedFilms.add(canonical);
          const knownReleaseDate = options.knownReleaseDates?.get(canonical);
          if (knownReleaseDate !== undefined) {
            if (knownReleaseDate >= afterMonth) {
              finishedMonth = true;
              break;
            }
            if (knownReleaseDate >= monthStart) matched++;
            continue;
          }
          options.onStatus?.("Reading " + canonical);
          const film = await readFilm(context, page, canonical, signal);
          if (film.releaseDate !== null && film.releaseDate >= afterMonth) {
            finishedMonth = true;
            break;
          }
          if (film.releaseDate !== null && film.releaseDate >= monthStart) {
            matched++;
            yield film;
          }
          await pause(delayMs, signal);
        }
        if (finishedMonth) break;
        current = listing.next === null ? null : new URL(listing.next, ORIGIN).toString();
      }
      if (visitedFilms.size === 0) throw new Error("Letterboxd's release-date page returned no films for " + year + ".");
      if (matched === 0) throw new Error("Letterboxd returned no films with earliest release dates in " + monthStart.slice(0, 7) + ".");
    },
    async close() {
      try {
        await page.close();
      } finally {
        await browser.close();
      }
    },
  };
}
