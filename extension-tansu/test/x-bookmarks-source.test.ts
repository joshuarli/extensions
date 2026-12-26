import { Effect } from "effect";
import { afterEach, expect, test, vi } from "vitest";
import { runDueSources } from "../src/sources.ts";
import { createXBookmarksSource, type XBookmarksDependencies } from "../src/x-bookmarks-source.ts";
import { fakeTansu, type FakeTansu } from "./fake-tansu.ts";

type Page = { readonly ids: readonly number[]; readonly next?: string } | Response;

const author = { rest_id: "7", core: { screen_name: "cook", name: "A Cook" } },
  post = (id: string, legacy: object = {}, more: object = {}) => ({
    rest_id: id,
    core: { user_results: { result: author } },
    legacy: { created_at: "Wed Oct 10 20:19:24 +0000 2018", full_text: `post ${id}`, ...legacy },
    ...more,
  }),
  timeline = (posts: readonly { rest_id: string }[], next?: string) => ({
    data: {
      bookmark_timeline_v2: {
        timeline: {
          instructions: [{
            type: "TimelineAddEntries",
            entries: [
              ...posts.map((result) => ({
                entryId: `tweet-${result.rest_id}`,
                sortIndex: "1",
                content: { itemContent: { tweet_results: { result } } },
              })),
              ...(next ? [{ entryId: "cursor-bottom-0", content: { value: next } }] : []),
            ],
          }],
        },
      },
    },
  }),
  cursor = (at: string | null, complete: boolean, account = "42") => JSON.stringify({ account, at, complete });

afterEach(() => vi.unstubAllGlobals());

/** Answers each page of bookmarks by the cursor that asks for it, "" being the newest page. */
function serveX(answer: (at: string) => object | Response): string[] {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const { cursor: at = "" } = JSON.parse(new URL(input).searchParams.get("variables") ?? "{}") as { cursor?: string };
    asked.push(at);
    const body = answer(at);
    return body instanceof Response ? body : Response.json(body);
  });
  return asked;
}

function servePages(pages: Record<string, Page>): string[] {
  return serveX((at) => {
    const page = pages[at];
    if (!page) throw new Error(`no page at ${at}`);
    return page instanceof Response ? page : timeline(page.ids.map((id) => post(String(id))), page.next);
  });
}

async function run(tansu: FakeTansu, overrides: Partial<XBookmarksDependencies> = {}): Promise<void> {
  const source = createXBookmarksSource({
    session: async () => ({ userId: "42", csrfToken: "csrf" }),
    readCredentials: async () => ({ authorization: "Bearer x", queryIds: { Bookmarks: "q" }, features: {} }),
    fetch: async () => new Response("webp", { headers: { "content-type": "image/webp" } }),
    toWebp: async (image) => image,
    now: () => 5,
    pageGapMs: 0,
    ...overrides,
  });
  await Effect.runPromise(runDueSources(tansu.client, [source]));
}

const failure = (tansu: FakeTansu) => tansu.calls.find(({ path }) => path.endsWith("/fail"))?.body;

test("the first pass reaches the oldest bookmark, past an empty page", async () => {
  const asked = servePages({ "": { ids: [4, 3], next: "b" }, b: { ids: [], next: "c" }, c: { ids: [2, 1], next: "c" } }),
    tansu = fakeTansu("x-bookmarks");
  await run(tansu);
  expect(asked).toEqual(["", "b", "c"]);
  expect([...tansu.items.keys()]).toEqual(["4", "3", "2", "1"]);
  expect(tansu.cursor()).toBe(cursor(null, true));
});

test("a later pass saves only new bookmarks and stops at a page it already has", async () => {
  const asked = servePages({ "": { ids: [3, 2], next: "b" }, b: { ids: [2, 1], next: "c" } }),
    tansu = fakeTansu("x-bookmarks", cursor(null, true));
  for (const id of ["1", "2"]) {
    tansu.items.set(id, { source: "x-bookmarks", externalId: id, title: id, url: null, capturedAtMs: 1, markdown: "" });
  }
  await run(tansu);
  expect(asked).toEqual(["", "b"]);
  expect(tansu.paths().filter((path) => path === "/items")).toHaveLength(1);
  expect(tansu.items.has("3")).toBe(true);
});

test("an interrupted first pass continues where it stopped, even over pages it already has", async () => {
  const asked = servePages({ b: { ids: [2], next: "c" }, c: { ids: [1] } }),
    tansu = fakeTansu("x-bookmarks", cursor("b", false));
  tansu.items.set("2", { source: "x-bookmarks", externalId: "2", title: "2", url: null, capturedAtMs: 1, markdown: "" });
  await run(tansu);
  expect(asked).toEqual(["b", "c"]);
  expect([...tansu.items.keys()]).toEqual(["2", "1"]);
});

test("three empty pages in a row are a failure, not the end of the bookmarks", async () => {
  servePages({ b: { ids: [], next: "c" }, c: { ids: [], next: "d" }, d: { ids: [], next: "e" } });
  const tansu = fakeTansu("x-bookmarks", cursor("b", false));
  await run(tansu);
  expect(failure(tansu)).toMatchObject({ error: "X returned 3 empty pages in a row." });
  expect(tansu.cursor()).toBe(cursor("b", false));
});

test("a position X no longer accepts starts a full pass from the newest bookmark", async () => {
  const asked = servePages({ old: Response.json({ errors: [{ message: "bad cursor" }] }), "": { ids: [2], next: "b" }, b: { ids: [1] } }),
    tansu = fakeTansu("x-bookmarks", cursor("old", true));
  await run(tansu);
  expect(asked).toEqual(["old", "", "b"]);
  expect([...tansu.items.keys()]).toEqual(["2", "1"]);
});

test("each failure names one thing to do and keeps the position", async () => {
  const fails = async (overrides: Partial<XBookmarksDependencies>, answer?: Response, start = cursor("b", false)) => {
    servePages({ b: answer ?? { ids: [] } });
    const tansu = fakeTansu("x-bookmarks", start);
    await run(tansu, overrides);
    expect(tansu.cursor()).toBe(start);
    return failure(tansu);
  };
  expect(await fails({ session: async () => ({ userId: null, csrfToken: null }) })).toMatchObject({ action: "Sign in to X in this browser." });
  expect(await fails({ readCredentials: async () => ({ queryIds: {}, features: {} }) })).toMatchObject({
    action: "Open https://x.com/i/bookmarks once in this browser.",
  });
  expect(await fails({}, undefined, cursor("b", false, "7"))).toMatchObject({ error: expect.stringContaining("different X account") });
  expect(await fails({}, new Response(null, { status: 404 }))).toMatchObject({
    action: "Open https://x.com/i/bookmarks once in this browser.",
  });
  expect(await fails({}, new Response(null, { status: 429, headers: { "retry-after": "900" } }))).toMatchObject({ retryInMinutes: 15 });
  expect(await fails({}, Response.json({ data: {} }))).toMatchObject({ action: "Update this extension." });
});

test("a bookmark becomes a note with its text, links, pictures and quoted post", async () => {
  serveX(() => timeline([
    post("9", {
      full_text: "Salt &amp; wait\n# not a heading\n1. neither https://t.co/link https://t.co/script https://t.co/pic",
      entities: {
        urls: [
          { url: "https://t.co/link", expanded_url: "https://example.com/a_b", display_url: "example.com/a_b" },
          { url: "https://t.co/script", expanded_url: "javascript:alert(1)", display_url: "safe.example" },
        ],
      },
      extended_entities: {
        media: [
          { type: "photo", media_url_https: "https://pbs.twimg.com/media/a.jpg", ext_alt_text: "A [fish]" },
          {
            type: "video",
            media_url_https: "https://pbs.twimg.com/media/b.jpg",
            video_info: { variants: [{ content_type: "video/mp4", bitrate: 1, url: "https://video.twimg.com/b.mp4" }] },
          },
        ],
      },
    }, { quoted_status_result: { result: post("8", { full_text: "Quoted\ntext" }) } }),
    post("7", {}, { quoted_status_result: { result: { __typename: "TweetTombstone" } } }),
  ]));
  const tansu = fakeTansu("x-bookmarks");
  await run(tansu, {
    fetch: async (input) =>
      String(input).includes("/a.jpg")
        ? new Response("webp", { headers: { "content-type": "image/webp" } })
        : new Response(null, { status: 403 }),
  });
  expect(tansu.items.get("9")).toEqual({
    source: "x-bookmarks",
    externalId: "9",
    title: "A Cook: Salt & wait # not a heading 1. neither",
    url: "https://x.com/cook/status/9",
    capturedAtMs: 5,
    markdown: [
      "# A Cook: Salt & wait # not a heading 1. neither",
      "[Post on X](<https://x.com/cook/status/9>) · A Cook (@cook) · 2018-10-10",
      "Salt & wait\n\\# not a heading\n1\\. neither [example.com/a\\_b](<https://example.com/a_b>) safe.example",
      "![[z-images/copied.webp]]",
      "![](<https://pbs.twimg.com/media/b.jpg>)",
      "[Watch the video](<https://video.twimg.com/b.mp4>)",
      "> [Quoted post](<https://x.com/cook/status/8>) · A Cook (@cook) · 2018-10-10\n>\n> Quoted\n> text\n",
    ].join("\n\n"),
  });
  expect(tansu.items.get("7")?.markdown).toContain("> The quoted post is unavailable.");
});

test("an exclamation mark directly before an expanded link is not an image", async () => {
  serveX(() => timeline([post("9", {
    full_text: "Look!https://t.co/link also!https://t.co/public",
    entities: { urls: [
      { url: "https://t.co/link", expanded_url: "http://127.0.0.1/secret.png", display_url: "local" },
      { url: "https://t.co/public", expanded_url: "https://public.example.com/", display_url: "public" },
    ] },
  })]));
  const tansu = fakeTansu("x-bookmarks");
  const fetched: string[] = [];
  await run(tansu, { fetch: async (input) => {
    fetched.push(String(input));
    return new Response("private", { headers: { "content-type": "image/webp" } });
  } });
  expect(fetched).toEqual([]);
  expect(tansu.items.get("9")?.markdown).toContain("Look\\![local](<http://127.0.0.1/secret.png>) also\\![public](<https://public.example.com/>)");
});
