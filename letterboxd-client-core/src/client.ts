import { randomUUID } from "node:crypto";
import { chromium, type Browser, type Page } from "playwright";
import { Schema } from "effect";
import { FilmMetadataSchema, type FilmMetadata } from "../../letterboxd-archive-core/src/model.ts";
import { filmUrlForSlug, filmsByEarliestReleaseIndexUrl, filmsByEarliestReleaseUrl } from "./operations.ts";
import { assertCompleteReleaseIndexPage, parseFilmPage, parseFullReviewText, parseReleaseIndexPage } from "./parse.ts";

export interface LetterboxdClientOptions {
  readonly cdpUrl: string;
  readonly signal?: AbortSignal | undefined;
  readonly onStatus?: ((message: string) => void) | undefined;
  readonly pageDelayMs?: number | undefined;
  readonly filmConcurrency?: number | undefined;
  readonly requestRatePerSec?: number | undefined;
  /** Indexed point lookup: return the stored release date for a film href, or null when unknown. */
  readonly knownReleaseDate?: ((href: string) => string | null) | undefined;
  readonly onScanPageComplete?: ((year: number, pageNumber: number, lastEntryHref: string) => void | Promise<void>) | undefined;
}

export interface RateBucket {
  readonly perSec: number;
  nextStart: number;
}

async function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  assertRunning(signal);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(); }, ms);
    const stop = (): void => { clearTimeout(timer); reject(new DOMException("Stopped", "AbortError")); };
    signal.addEventListener("abort", stop, { once: true });
  });
}

async function paceBatch(bucket: RateBucket, requestCount: number, signal: AbortSignal): Promise<void> {
  const now = Date.now();
  const start = Math.max(now, bucket.nextStart);
  bucket.nextStart = start + (requestCount / bucket.perSec) * 1000;
  const waitMs = start - now;
  if (waitMs > 0) await sleepAbortable(waitMs, signal);
}

export interface ScanResumePosition {
  readonly pageNumber: number;
  readonly lastEntryHref: string;
}

export interface LetterboxdClient {
  filmsForMonth(year: number, month: number): AsyncGenerator<FilmMetadata>;
  filmsForYear(year: number, resume?: ScanResumePosition): AsyncGenerator<FilmMetadata>;
  filmsBySlug(slugs: readonly string[]): AsyncGenerator<FilmMetadata>;
  close(): Promise<void>;
}

interface FetchedText {
  readonly status: number;
  readonly url: string;
  readonly cfMitigated: string | null;
  readonly text: string;
}

const ORIGIN = "https://letterboxd.com";
const FETCH_TIMEOUT_MS = 30_000;

function assertRunning(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException("Stopped", "AbortError");
}

function isCloudflareChallenge(response: FetchedText): boolean {
  return response.cfMitigated === "challenge"
    || /<title>\s*(?:just a moment|checking your browser)|id=["'](?:challenge-form|cf-challenge-running)["']/iu.test(response.text);
}

function isSessionFailure(response: FetchedText): boolean {
  if (response.status === 429) return true;
  if (isCloudflareChallenge(response)) return true;
  try {
    const target = new URL(response.url);
    return target.origin === ORIGIN && /^\/(?:sign-in|login)\/?$/u.test(target.pathname);
  } catch {
    return false;
  }
}

function checkFetched(response: FetchedText): void {
  if (isCloudflareChallenge(response)) {
    throw new Error("Letterboxd returned a Cloudflare challenge. Open the public site in the attached browser and retry.");
  }
  const target = new URL(response.url);
  if (target.origin !== ORIGIN) throw new Error("Letterboxd redirected outside " + ORIGIN + ": " + target.origin);
  if (/^\/(?:sign-in|login)\/?$/u.test(target.pathname)) {
    throw new Error("Letterboxd redirected to sign-in for a public page. Sign-in is required for this route.");
  }
  if (response.status < 200 || response.status >= 300) throw new Error("Letterboxd returned HTTP " + response.status + " for " + target);
}

function letterboxdUrl(url: string): string {
  const target = new URL(url, ORIGIN);
  if (target.origin !== ORIGIN) throw new Error("Refusing to fetch outside " + ORIGIN + ": " + url);
  return target.toString();
}

const sessionRefreshes = new WeakMap<Page, Promise<void>>();

async function refreshSession(page: Page, signal: AbortSignal, onStatus: LetterboxdClientOptions["onStatus"], backoffMs: number): Promise<void> {
  onStatus?.("Letterboxd session expired; refreshing browser clearance with a real navigation.");
  assertRunning(signal);
  const response = await page.goto(ORIGIN + "/films/", { waitUntil: "domcontentloaded", timeout: 30_000 });
  assertRunning(signal);
  if (response === null) throw new Error("Letterboxd session refresh navigation returned no response.");
  onStatus?.("Waiting " + backoffMs / 1000 + "s for the session to recover before retrying.");
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(); }, backoffMs);
    const stop = (): void => { clearTimeout(timer); reject(new DOMException("Stopped", "AbortError")); };
    signal.addEventListener("abort", stop, { once: true });
  });
}

async function refreshSessionOnce(page: Page, signal: AbortSignal, onStatus: LetterboxdClientOptions["onStatus"], backoffMs: number): Promise<void> {
  const existing = sessionRefreshes.get(page);
  if (existing !== undefined) return existing;
  const task = refreshSession(page, signal, onStatus, backoffMs).finally(() => {
    sessionRefreshes.delete(page);
  });
  sessionRefreshes.set(page, task);
  return task;
}

async function rawFetchTexts(
  page: Page,
  urls: readonly string[],
  signal: AbortSignal,
  onStatus: LetterboxdClientOptions["onStatus"],
): Promise<readonly FetchedText[]> {
  assertRunning(signal);
  const targets = urls.map(letterboxdUrl);
  const evaluation = page.evaluate(async ({ targets, timeoutMs }) => {
    const controllers = targets.map(() => new AbortController());
    const tasks = targets.map(async (target, index) => {
      const controller = controllers[index];
      if (controller === undefined) throw new Error("Missing fetch controller.");
      const timer = setTimeout(() => controller.abort(new DOMException("Letterboxd fetch timed out.", "TimeoutError")), timeoutMs);
      try {
        const response = await fetch(target, { credentials: "include", signal: controller.signal });
        return {
          status: response.status,
          url: response.url,
          cfMitigated: response.headers.get("cf-mitigated"),
          text: await response.text(),
        };
      } finally {
        clearTimeout(timer);
      }
    });
    try {
      return await Promise.all(tasks);
    } catch (error) {
      for (const controller of controllers) controller.abort(error);
      await Promise.allSettled(tasks);
      throw error;
    }
  }, { targets, timeoutMs: FETCH_TIMEOUT_MS });
  let stopFetch: (() => void) | null = null;
  const stopped = new Promise<never>((_resolve, reject) => {
    stopFetch = () => {
      void page.close().then(undefined, (error: unknown) => {
        onStatus?.("Could not close the Letterboxd fetch page after interruption: " + String(error));
      });
      reject(new DOMException("Stopped", "AbortError"));
    };
    signal.addEventListener("abort", stopFetch, { once: true });
  });
  let responses: readonly FetchedText[];
  try {
    responses = await Promise.race([evaluation, stopped]);
  } finally {
    if (stopFetch !== null) signal.removeEventListener("abort", stopFetch);
  }
  assertRunning(signal);
  return responses;
}

const SESSION_RECOVERY_BACKOFF_MS = [20_000, 60_000] as const;
const SERVER_ERROR_RETRIES = 2;
const SERVER_ERROR_BACKOFF_MS = 5_000;

export async function fetchLetterboxdTexts(
  page: Page,
  urls: readonly string[],
  signal: AbortSignal,
  onStatus: LetterboxdClientOptions["onStatus"],
  recoveryBackoffMs: readonly number[] = SESSION_RECOVERY_BACKOFF_MS,
  bucket?: RateBucket | undefined,
): Promise<readonly FetchedText[]> {
  let sessionAttempts = 0;
  let serverErrorRetries = 0;
  for (;;) {
    if (bucket !== undefined) await paceBatch(bucket, urls.length, signal);
    const responses = await rawFetchTexts(page, urls, signal, onStatus);
    if (responses.some(isSessionFailure)) {
      if (sessionAttempts >= recoveryBackoffMs.length) {
        for (const response of responses) checkFetched(response);
        return responses;
      }
      await refreshSessionOnce(page, signal, onStatus, recoveryBackoffMs[sessionAttempts]!);
      sessionAttempts++;
      continue;
    }
    if (responses.some((response) => response.status >= 500) && serverErrorRetries < SERVER_ERROR_RETRIES) {
      serverErrorRetries++;
      onStatus?.("Letterboxd returned a server error; retrying in " + SERVER_ERROR_BACKOFF_MS / 1000 + "s.");
      await sleepAbortable(SERVER_ERROR_BACKOFF_MS, signal);
      continue;
    }
    for (const response of responses) checkFetched(response);
    return responses;
  }
}

async function fetchText(page: Page, url: string, signal: AbortSignal, onStatus: LetterboxdClientOptions["onStatus"], bucket?: RateBucket): Promise<FetchedText> {
  const responses = await fetchLetterboxdTexts(page, [url], signal, onStatus, SESSION_RECOVERY_BACKOFF_MS, bucket);
  const response = responses[0];
  if (response === undefined) throw new Error("Letterboxd fetch returned no response for " + url);
  return response;
}

export interface ChallengeWait {
  readonly waitMs: number;
  readonly pollMs: number;
}

const CHALLENGE_WAIT: ChallengeWait = { waitMs: 300_000, pollMs: 1_000 };

async function load(page: Page, target: string, signal: AbortSignal): Promise<FetchedText> {
  const response = await page.goto(target, { waitUntil: "domcontentloaded", timeout: 30_000 });
  assertRunning(signal);
  if (response === null) throw new Error("Letterboxd navigation returned no response: " + target);
  return {
    status: response.status(),
    url: response.url(),
    cfMitigated: response.headers()["cf-mitigated"] ?? null,
    text: await page.content(),
  };
}

async function awaitChallengeClearance(
  page: Page,
  signal: AbortSignal,
  onStatus: LetterboxdClientOptions["onStatus"],
  wait: ChallengeWait,
): Promise<boolean> {
  onStatus?.("Letterboxd is showing a Cloudflare check. Complete it in the browser window; waiting up to "
    + wait.waitMs / 1000 + "s.");
  await page.bringToFront();
  const deadline = Date.now() + wait.waitMs;
  while (Date.now() < deadline) {
    await sleepAbortable(wait.pollMs, signal);
    let text: string;
    try {
      text = await page.content();
    } catch (error) {
      // Playwright cannot read content while the solved challenge navigates to the real page; the next poll reads it.
      if (/navigat|context was destroyed/iu.test(String(error))) continue;
      throw error;
    }
    if (!isCloudflareChallenge({ status: 200, url: page.url(), cfMitigated: null, text })) return true;
  }
  return false;
}

export async function navigate(
  page: Page,
  url: string,
  signal: AbortSignal,
  onStatus: LetterboxdClientOptions["onStatus"],
  challengeWait: ChallengeWait = CHALLENGE_WAIT,
): Promise<void> {
  assertRunning(signal);
  const target = letterboxdUrl(url);
  const stopNavigation = (): void => {
    void page.close().then(undefined, (error: unknown) => {
      onStatus?.("Could not close the Letterboxd page after interruption: " + String(error));
    });
  };
  signal.addEventListener("abort", stopNavigation, { once: true });
  try {
    const loaded = await load(page, target, signal);
    if (isCloudflareChallenge(loaded) && await awaitChallengeClearance(page, signal, onStatus, challengeWait)) {
      checkFetched(await load(page, target, signal));
      return;
    }
    checkFetched(loaded);
  } finally {
    signal.removeEventListener("abort", stopNavigation);
  }
}

async function readFilm(page: Page, url: string, signal: AbortSignal, onStatus: LetterboxdClientOptions["onStatus"], bucket?: RateBucket): Promise<FilmMetadata> {
  assertRunning(signal);
  const filmUrl = letterboxdUrl(url);
  const match = /^https:\/\/letterboxd\.com\/film\/([^/]+)\/$/u.exec(filmUrl);
  if (match === null) throw new Error("Unrecognized Letterboxd film URL: " + filmUrl);
  const slug = match[1]!;
  const capturedAt = new Date().toISOString();
  const [filmPage, filmJson, statistics, histogram] = await fetchLetterboxdTexts(page, [
    filmUrl,
    ORIGIN + "/film/" + slug + "/json/",
    ORIGIN + "/csi/film/" + slug + "/stats/",
    ORIGIN + "/csi/film/" + slug + "/rating-histogram/",
  ], signal, onStatus, SESSION_RECOVERY_BACKOFF_MS, bucket);
  if (filmPage === undefined || filmJson === undefined || statistics === undefined || histogram === undefined) {
    throw new Error("Letterboxd returned an incomplete film response set for " + filmUrl);
  }
  const parsed = parseFilmPage({
    html: filmPage.text,
    jsonText: filmJson.text,
    statsHtml: statistics.text,
    histogramHtml: histogram.text,
    capturedAt,
  });
  if (parsed.truncatedReviews.length === 0) return parsed.film;
  const fullTexts = await fetchLetterboxdTexts(
    page,
    parsed.truncatedReviews.map((review) => review.fullTextUrl),
    signal,
    onStatus,
    SESSION_RECOVERY_BACKOFF_MS,
    bucket,
  );
  const byViewingId = new Map(parsed.truncatedReviews.map((review, index) => {
    const response = fullTexts[index];
    if (response === undefined) throw new Error("Letterboxd returned no full review text for " + review.viewingId);
    return [review.viewingId, parseFullReviewText(response.text)] as const;
  }));
  const film = {
    ...parsed.film,
    popularReviews: parsed.film.popularReviews.map((review) => {
      const fullText = byViewingId.get(review.viewingId);
      return fullText === undefined ? review : { ...review, bodyHtml: fullText.bodyHtml };
    }),
  };
  return Schema.decodeUnknownSync(FilmMetadataSchema)(film);
}

async function pause(ms: number, signal: AbortSignal): Promise<void> {
  assertRunning(signal);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(); }, ms);
    const stop = (): void => { clearTimeout(timer); reject(new DOMException("Stopped", "AbortError")); };
    signal.addEventListener("abort", stop, { once: true });
  });
}

export async function connectLetterboxd(options: LetterboxdClientOptions): Promise<LetterboxdClient> {
  const { cdpUrl } = options;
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
        const request = route.request();
        const requestUrl = new URL(request.url());
        const challengeAsset = requestUrl.hostname === "challenges.cloudflare.com" || requestUrl.pathname.startsWith("/cdn-cgi/");
        const type = request.resourceType();
        if (!challengeAsset && (type === "image" || type === "media" || type === "font" || type === "stylesheet")) {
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
  const delayMs = options.pageDelayMs ?? 250;
  const filmConcurrency = options.filmConcurrency ?? 4;
  const ratePerSec = options.requestRatePerSec ?? 0;
  if (ratePerSec < 0 || ratePerSec > 100) throw new Error("Request rate must be between 0 (unlimited) and 100 per second.");
  const bucket: RateBucket | undefined = ratePerSec > 0 ? { perSec: ratePerSec, nextStart: 0 } : undefined;
  if (!Number.isInteger(filmConcurrency) || filmConcurrency < 1 || filmConcurrency > 16) {
    throw new Error("Film concurrency must be an integer between 1 and 16.");
  }
  return {
    async *filmsForMonth(year, month) {
      const monthStart = year + "-" + String(month).padStart(2, "0") + "-01";
      const afterMonth = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
      yield* scanYear(year, monthStart, afterMonth);
    },
    async *filmsForYear(year, resume) {
      yield* scanYear(year, null, null, resume ?? null);
    },
    async *filmsBySlug(slugs) {
      for (const slug of slugs) {
        assertRunning(signal);
        const href = filmUrlForSlug(slug);
        if (options.knownReleaseDate?.(href) != null) {
          options.onStatus?.("Skipping already archived " + href);
          continue;
        }
        options.onStatus?.("Reading " + href);
        yield await readFilm(page, href, signal, options.onStatus, bucket);
        await pause(delayMs, signal);
      }
    },
    async close() {
      try {
        await page.close();
      } finally {
        await browser.close();
      }
    },
  };

  async function* scanYear(year: number, monthStart: string | null, afterMonth: string | null, resume: ScanResumePosition | null = null): AsyncGenerator<FilmMetadata> {
      await navigate(page, filmsByEarliestReleaseUrl(year), signal, options.onStatus);
      const visitedFilms = new Set<string>();
      let matched = 0;
      let finishedMonth = false;
      let scanEnded = false;
      let nextPageNumber = resume === null ? 1 : resume.pageNumber;
      let resumeValidated = resume === null;
      const scanToken = randomUUID();
      while (!finishedMonth && !scanEnded) {
        assertRunning(signal);
        const batchNumbers = Array.from({ length: filmConcurrency }, (_unused, offset) => nextPageNumber + offset);
        const batch = await Promise.allSettled(batchNumbers.map(async (pageNumber) => {
          const indexUrl = filmsByEarliestReleaseIndexUrl(year, pageNumber, scanToken);
          const indexResponse = await fetchText(page, indexUrl, signal, options.onStatus, bucket);
          return { pageNumber, listing: parseReleaseIndexPage(indexResponse.text) };
        }));
        nextPageNumber += batchNumbers.length;
        for (const result of batch) {
          if (scanEnded || finishedMonth) break;
          if (result.status === "rejected") throw result.reason;
          const { pageNumber, listing } = result.value;
          if (listing.entries.length === 0) {
            scanEnded = true;
            break;
          }
          assertCompleteReleaseIndexPage(listing, pageNumber);
          if (!resumeValidated) {
            resumeValidated = true;
            const lastEntry = listing.entries[listing.entries.length - 1];
            if (lastEntry === undefined || letterboxdUrl(lastEntry.href) !== resume?.lastEntryHref) {
              options.onStatus?.("Release index alignment changed since the last scan; restarting page scan from the beginning.");
              nextPageNumber = 1;
              scanEnded = false;
              break;
            }
          }
          const unseen: { href: string; knownReleaseDate: string | undefined }[] = [];
          for (const entry of listing.entries) {
            const href = letterboxdUrl(entry.href);
            if (visitedFilms.has(href)) continue;
            visitedFilms.add(href);
            unseen.push({ href, knownReleaseDate: options.knownReleaseDate?.(href) ?? undefined });
          }
          let read = 0;
          for (let chunkStart = 0; chunkStart < unseen.length && !finishedMonth; chunkStart += filmConcurrency) {
            const chunk = unseen.slice(chunkStart, chunkStart + filmConcurrency);
            const fetched = await Promise.all(chunk.map(async (item) => {
              if (item.knownReleaseDate !== undefined) return { item, film: null };
              options.onStatus?.("Reading " + item.href);
              return { item, film: await readFilm(page, item.href, signal, options.onStatus, bucket) };
            }));
            for (const { item, film } of fetched) {
              const releaseDate = item.knownReleaseDate ?? film?.releaseDate ?? null;
              if (afterMonth !== null && releaseDate !== null && releaseDate >= afterMonth) {
                finishedMonth = true;
                break;
              }
              if (monthStart === null || (releaseDate !== null && releaseDate >= monthStart)) {
                matched++;
                if (film !== null && item.knownReleaseDate === undefined) yield film;
              }
            }
            const fetchedAny = chunk.some((item) => item.knownReleaseDate === undefined);
            if (!finishedMonth && fetchedAny && chunkStart + filmConcurrency < unseen.length) await pause(delayMs, signal);
          }
          read = unseen.filter((item) => item.knownReleaseDate === undefined).length;
          options.onStatus?.("Scanned " + year + " release index page " + pageNumber + ": " + read + " new, " + (unseen.length - read) + " known, " + listing.entries.length + " entries");
          const lastEntry = listing.entries[listing.entries.length - 1];
          if (lastEntry !== undefined && options.onScanPageComplete !== undefined) {
            await options.onScanPageComplete(year, pageNumber, letterboxdUrl(lastEntry.href));
          }
          if (!listing.hasNext) scanEnded = true;
        }
      }
      if (monthStart !== null && visitedFilms.size === 0) throw new Error("Letterboxd's release-date page returned no films for " + year + ".");
      if (monthStart !== null && matched === 0) throw new Error("Letterboxd returned no films with earliest release dates in " + monthStart + ".");
    }

}
