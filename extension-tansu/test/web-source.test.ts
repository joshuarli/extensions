import { readFileSync } from "node:fs";
import { Effect } from "effect";
import { beforeAll, expect, test } from "vitest";
import { createTansuClient } from "../src/client.ts";
import { createWebSource, isPublicHost } from "../src/web-source.ts";
import { initSync } from "../vendor/defuddle-wasm/defuddle_wasm.js";

beforeAll(() => {
  initSync({ module: readFileSync(new URL("../vendor/defuddle-wasm/defuddle_wasm_bg.wasm", import.meta.url)) });
});

const text = "Salt the fish and leave it on a rack in the fridge until the skin is dry to the touch. ".repeat(8),
  article = `<!doctype html><title>Drying fish</title><article><h1>Drying fish</h1><p>${text}</p><p>Crème fraîche.</p>
<img src="https://192.168.1.1/admin.png" alt="Router"><img src="/rack.png" alt="Rack"></article>`;

function webPage(answer: (url: string, init?: RequestInit) => Response) {
  const requests: { url: string; credentials: RequestCredentials | undefined; cache: RequestCache | undefined }[] = [],
    client = createTansuClient({ origin: "https://notes.example.com", token: "tansu_a" }, async () =>
      Response.json({ mutationId: "m", name: "n", markdown: "![[z-images/rack.webp]]" }, { status: 201 })),
    source = createWebSource(client, {
      fetch: async (input, init) => {
        requests.push({ url: String(input), credentials: init?.credentials, cache: init?.cache });
        return answer(String(input), init);
      },
      toWebp: async (image) => image,
      now: () => 5,
    });
  return { requests, read: (url: string) => source.read(new URL(url)) };
}

const html = (body: BodyInit, type = "text/html") => new Response(body, { headers: { "content-type": type } });

test("a linked page becomes a note, read over HTTPS without cookies or private addresses", async () => {
  const { requests, read } = webPage((url) =>
      url.endsWith(".png") ? new Response("p", { headers: { "content-type": "image/png" } }) : html(article)),
    item = await Effect.runPromise(read("http://blog.example.com/fish#top"));
  expect(item).toMatchObject({ source: "web", externalId: "https://blog.example.com/fish", title: "Drying fish", capturedAtMs: 5 });
  expect(item.markdown).toContain("Crème fraîche.");
  expect(item.markdown).toContain("![[z-images/rack.webp]]");
  expect(item.markdown).toContain("https://192.168.1.1/admin.png");
  expect(requests).toEqual([
    { url: "https://blog.example.com/fish#top", credentials: "omit", cache: "no-store" },
    { url: "https://blog.example.com/rack.png", credentials: "omit", cache: "no-store" },
  ]);
});

test("reads the character set from the header or the page", async () => {
  const bytes = (markup: string) => Uint8Array.from(markup, (character) => character.charCodeAt(0)),
    page = (meta: string) => bytes(`<html><head>${meta}<title>Fish</title></head><body><article><p>${text}</p><p>Crème</p></article></body></html>`);
  for (const response of [html(page(""), "text/html; charset=ISO-8859-1"), html(page('<meta charset="iso-8859-1">'))]) {
    const item = await Effect.runPromise(webPage(() => response).read("https://blog.example.com/"));
    expect(item.markdown).toContain("Crème");
  }
});

test("only failures that may pass are tried again", async () => {
  const failure = (answer: () => Response) => Effect.runPromise(Effect.flip(webPage(answer).read("https://blog.example.com/")));
  for (const status of [408, 429, 503]) {
    expect(await failure(() => new Response("", { status }))).toMatchObject({ retryable: true });
  }
  expect(await failure(() => new Response("", { status: 403 }))).toMatchObject({
    retryable: false,
    message: "The site answered with HTTP 403. Open the page and save it from the extension.",
  });
  expect(await failure(() => html("%PDF", "application/pdf"))).toMatchObject({ retryable: false });
  expect(await failure(() => html("<title>App</title><div id=root></div>"))).toMatchObject({ retryable: false });
  expect(await failure(() => html("x".repeat(9 * 1024 * 1024)))).toMatchObject({ retryable: false, message: "The answer is too large." });
  expect(await failure(() => {
    throw new TypeError("Failed to fetch");
  })).toMatchObject({ retryable: true });
});

test("a private address is refused, also after a redirect", async () => {
  const direct = webPage(() => html(article));
  expect(await Effect.runPromise(Effect.flip(direct.read("https://192.168.1.1/")))).toMatchObject({ retryable: false });
  expect(direct.requests).toEqual([]);
  const redirected = webPage(() => Object.defineProperty(html(article), "url", { value: "https://router.local/" }));
  expect(await Effect.runPromise(Effect.flip(redirected.read("https://blog.example.com/")))).toMatchObject({ retryable: false });

  for (const address of ["https://127.1/", "https://2130706433/", "https://[::1]/", "https://localhost/", "https://nas/", "https://host.tail1.ts.net/", "https://nas.local./"]) {
    expect(isPublicHost(new URL(address).hostname), address).toBe(false);
  }
  for (const host of ["example.com", "1.example.com", "xn--bcher-kva.example"]) expect(isPublicHost(host), host).toBe(true);
});

test("an agent web import refuses a private redirect before another request", async () => {
  const followed: string[] = [],
    { requests, read } = webPage((_url, init) => {
      // Simulate browser auto-follow in the injected fetcher, not a real network request.
      if (init?.redirect !== "manual") {
        followed.push("https://router.local/");
        return Object.defineProperty(html(article), "url", { value: "https://router.local/" });
      }
      return new Response(null, { status: 302, headers: { location: "https://router.local/" } });
    });
  expect(await Effect.runPromise(Effect.flip(read("https://blog.example.com/")))).toMatchObject({
    retryable: false,
  });
  expect(requests).toEqual([{ url: "https://blog.example.com/", credentials: "omit", cache: "no-store" }]);
  expect(followed).toEqual([]);
});

test("readable HTTPS redirects are followed under the original public import policy", async () => {
  const { requests, read } = webPage((url, init) => {
    expect(init?.redirect).toBe("manual");
    if (url.endsWith("/start")) return new Response(null, { status: 302, headers: { location: "https://another.example.com/article" } });
    return Object.defineProperty(html(`<title>Fish</title><article><h1>Fish</h1><p>${text}</p></article>`), "url", { value: url });
  });
  expect(await Effect.runPromise(read("https://blog.example.com/start"))).toMatchObject({ url: "https://another.example.com/article" });
  expect(requests.map(({ url }) => url)).toEqual(["https://blog.example.com/start", "https://another.example.com/article"]);
});

test("an opaque manual redirect is refused rather than retried", async () => {
  const { requests, read } = webPage(() => Object.defineProperty(new Response(null), "type", { value: "opaqueredirect" }));
  expect(await Effect.runPromise(Effect.flip(read("https://blog.example.com/start")))).toMatchObject({ retryable: false });
  expect(requests).toHaveLength(1);
});
