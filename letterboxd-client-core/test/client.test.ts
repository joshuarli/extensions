import type { Page } from "playwright";
import { describe, expect, it } from "vitest";
import { fetchLetterboxdTexts, navigate } from "../src/client.ts";

describe("fetchLetterboxdTexts", () => {
  it("closes the fetch page and rejects when interrupted during a stalled evaluation", async () => {
    let closed = false;
    const page = {
      evaluate: () => new Promise<never>(() => {}),
      close: async () => { closed = true; },
    } as unknown as Page;
    const controller = new AbortController();
    const pending = fetchLetterboxdTexts(page, ["https://letterboxd.com/film/example/"], controller.signal, undefined);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(closed).toBe(true);
  });

  const cleanResponse = { status: 200, url: "https://letterboxd.com/film/example/", cfMitigated: null, text: "<html>film</html>" };
  const signInResponse = { status: 200, url: "https://letterboxd.com/sign-in/", cfMitigated: null, text: "<html>sign in</html>" };

  function scriptedPage(script: readonly object[][], navigations: string[]): { page: Page } {
    let calls = 0;
    const page = {
      evaluate: () => {
        const responses = script[Math.min(calls, script.length - 1)];
        calls++;
        return Promise.resolve(responses);
      },
      goto: (url: string) => {
        navigations.push(url);
        return Promise.resolve({ status: () => 200, url: () => url, headers: () => ({}) });
      },
      close: async () => {},
    } as unknown as Page;
    return { page };
  }

  it("refreshes the session with a real navigation and retries after a sign-in redirect", { timeout: 15_000 }, async () => {
    const navigations: string[] = [];
    const { page } = scriptedPage([[signInResponse], [cleanResponse]], navigations);
    const responses = await fetchLetterboxdTexts(page, ["https://letterboxd.com/film/example/"], new AbortController().signal, undefined, [1]);
    expect(responses[0]?.url).toBe("https://letterboxd.com/film/example/");
    expect(navigations).toEqual(["https://letterboxd.com/films/"]);
  });

  it("exhausts session recovery attempts and throws when the redirect persists", { timeout: 20_000 }, async () => {
    const navigations: string[] = [];
    const { page } = scriptedPage([[signInResponse]], navigations);
    await expect(fetchLetterboxdTexts(page, ["https://letterboxd.com/film/example/"], new AbortController().signal, undefined, [1, 1]))
      .rejects.toThrow("redirected to sign-in");
    expect(navigations).toEqual(["https://letterboxd.com/films/", "https://letterboxd.com/films/"]);
  });

  it("shares one session refresh across concurrent fetches", { timeout: 15_000 }, async () => {
    const navigations: string[] = [];
    const { page } = scriptedPage([[signInResponse], [signInResponse], [cleanResponse], [cleanResponse]], navigations);
    const signal = new AbortController().signal;
    const [first, second] = await Promise.all([
      fetchLetterboxdTexts(page, ["https://letterboxd.com/film/example/"], signal, undefined, [1]),
      fetchLetterboxdTexts(page, ["https://letterboxd.com/film/other/"], signal, undefined, [1]),
    ]);
    expect(first[0]?.url).toBe("https://letterboxd.com/film/example/");
    expect(second[0]?.url).toBe("https://letterboxd.com/film/example/");
    expect(navigations).toEqual(["https://letterboxd.com/films/"]);
  });

  it("does not mistake the film slugged sign-in for an auth redirect", async () => {
    const navigations: string[] = [];
    const filmResponse = { status: 200, url: "https://letterboxd.com/film/sign-in/", cfMitigated: null, text: "<html>film</html>" };
    const { page } = scriptedPage([[filmResponse]], navigations);
    const responses = await fetchLetterboxdTexts(page, ["https://letterboxd.com/film/sign-in/"], new AbortController().signal, undefined, [1]);
    expect(responses[0]?.url).toBe("https://letterboxd.com/film/sign-in/");
    expect(navigations).toEqual([]);
  });

  it("retries server errors without a session refresh", { timeout: 15_000 }, async () => {
    const navigations: string[] = [];
    const errorResponse = { status: 500, url: "https://letterboxd.com/film/example/", cfMitigated: null, text: "server error" };
    const { page } = scriptedPage([[errorResponse], [cleanResponse]], navigations);
    const responses = await fetchLetterboxdTexts(page, ["https://letterboxd.com/film/example/"], new AbortController().signal, undefined, [1]);
    expect(responses[0]?.status).toBe(200);
    expect(navigations).toEqual([]);
  });

  it("throws after exhausting server error retries", { timeout: 20_000 }, async () => {
    const navigations: string[] = [];
    const errorResponse = { status: 500, url: "https://letterboxd.com/film/example/", cfMitigated: null, text: "server error" };
    const { page } = scriptedPage([[errorResponse]], navigations);
    await expect(fetchLetterboxdTexts(page, ["https://letterboxd.com/film/example/"], new AbortController().signal, undefined, [1]))
      .rejects.toThrow("HTTP 500");
  });

  it("paces batches to the request rate budget", { timeout: 15_000 }, async () => {
    const navigations: string[] = [];
    const { page } = scriptedPage([[cleanResponse]], navigations);
    const bucket = { perSec: 20, nextStart: 0 };
    const signal = new AbortController().signal;
    const start = Date.now();
    for (let i = 0; i < 3; i++) {
      await fetchLetterboxdTexts(page, ["https://letterboxd.com/film/example/"], signal, undefined, undefined, bucket);
    }
    const elapsed = Date.now() - start;
    expect(elapsed).toBeGreaterThanOrEqual(90);
    expect(navigations).toEqual([]);
  });
});

describe("navigate", () => {
  const challengeHtml = "<html><head><title>Just a moment...</title></head></html>";
  const filmsHtml = "<html><head><title>Films • Letterboxd</title></head></html>";

  function challengedPage(contents: readonly (string | Error)[]): { page: Page; navigations: string[]; fronted: () => boolean } {
    const navigations: string[] = [];
    let reads = 0;
    let fronted = false;
    const page = {
      goto: (url: string) => {
        navigations.push(url);
        const challenged = navigations.length === 1;
        return Promise.resolve({
          status: () => challenged ? 403 : 200,
          url: () => url,
          headers: () => challenged ? { "cf-mitigated": "challenge" } : {},
        });
      },
      content: () => {
        const next = contents[Math.min(reads, contents.length - 1)];
        reads++;
        return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
      },
      url: () => "https://letterboxd.com/films/",
      bringToFront: async () => { fronted = true; },
      close: async () => {},
    } as unknown as Page;
    return { page, navigations, fronted: () => fronted };
  }

  it("waits for the Cloudflare check to clear, then reloads the target", async () => {
    const { page, navigations, fronted } = challengedPage([
      challengeHtml,
      challengeHtml,
      new Error("Execution context was destroyed, most likely because of a navigation"),
      filmsHtml,
    ]);
    await navigate(page, "https://letterboxd.com/films/", new AbortController().signal, undefined, { waitMs: 1_000, pollMs: 1 });
    expect(fronted()).toBe(true);
    expect(navigations).toEqual(["https://letterboxd.com/films/", "https://letterboxd.com/films/"]);
  });

  it("reports the challenge when it is not completed in time", async () => {
    const { page, navigations } = challengedPage([challengeHtml]);
    await expect(navigate(page, "https://letterboxd.com/films/", new AbortController().signal, undefined, { waitMs: 20, pollMs: 1 }))
      .rejects.toThrow("Cloudflare challenge");
    expect(navigations).toEqual(["https://letterboxd.com/films/"]);
  });

  it("stops waiting when interrupted", async () => {
    const { page } = challengedPage([challengeHtml]);
    const controller = new AbortController();
    const pending = navigate(page, "https://letterboxd.com/films/", controller.signal, undefined, { waitMs: 60_000, pollMs: 10 });
    setTimeout(() => controller.abort(), 30);
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});
