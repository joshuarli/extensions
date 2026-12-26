import { afterEach, describe, expect, it, vi } from "vitest";
import { assertSavedPage, connectInstagram, MediaTooLarge, type InstagramClientDeps } from "../src/client.ts";
import { queryBody, type ProfileSession } from "../src/capture.ts";
import { InstagramRequestFailure, parksJob } from "../src/failures.ts";

const COOKIES = [
  { name: "sessionid", value: "session", domain: ".instagram.com" },
  { name: "csrftoken", value: "csrf", domain: ".instagram.com" },
  { name: "ds_user_id", value: "acct-1", domain: ".instagram.com" },
];

const PROFILE: ProfileSession = {
  username: "alice",
  query: { docId: "123", variables: { count: 12 } },
};

const TAGGED: ProfileSession = {
  username: "alice",
  query: { docId: "456", variables: { user_id: "42", count: 12 } },
};

function outcome(status: number, payload: unknown): { status: number; text: string; retryAfter: string | null } {
  return { status, text: JSON.stringify(payload), retryAfter: null };
}

function page(edges: unknown[], cursor: string | null, hasNext: boolean) {
  return {
    status: 200,
    text: JSON.stringify({
      status: 200,
      data: {
        xdt_api__v1__feed__user_timeline_graphql_connection: {
          edges,
          page_info: { has_next_page: hasNext, end_cursor: cursor },
        },
      },
    }),
    retryAfter: null,
  };
}

function taggedResult(edges: unknown[], cursor: string | null, hasNext: boolean) {
  return {
    status: 200,
    text: JSON.stringify({
      status: 200,
      data: {
        xdt_api__v1__usertags__user_id__feed_connection: {
          edges,
          page_info: { has_next_page: hasNext, end_cursor: cursor },
        },
      },
    }),
    retryAfter: null,
  };
}

function harness(overrides: Partial<InstagramClientDeps> = {}): InstagramClientDeps {
  return {
    cookies: async () => COOKIES,
    navigate: async () => {},
    pageText: async () => "",
    onRequest: () => () => {},
    fetch: async () => outcome(200, {}),
    savedShortcodes: async () => [],
    postPage: async () => [],
    runQuery: async () => page([{ node: { code: "abc" } }], null, false),
    fetchBytes: async () => new Uint8Array([1, 2]),
    capture: () => () => {},
    sleep: async () => {},
    ...overrides,
  };
}

function harnessWithoutFetchBytes(): Omit<InstagramClientDeps, "fetchBytes"> {
  return {
    cookies: async () => COOKIES,
    navigate: async () => {},
    pageText: async () => "",
    onRequest: () => () => {},
    fetch: async () => outcome(200, {}),
    savedShortcodes: async () => [],
    postPage: async () => [],
    runQuery: async () => page([{ node: { code: "abc" } }], null, false),
    capture: () => () => {},
    sleep: async () => {},
  };
}

describe("connectInstagram", () => {
  it("guards the signed-in account before any archive request", async () => {
    const fetch = vi.fn(async () => outcome(200, {})),
      navigate = vi.fn(async () => {}),
      runQuery = vi.fn(async () => page([], null, false));
    const client = connectInstagram({
      cdpUrl: "http://unused",
      expectedAccountId: "acct-other",
      dependencies: harness({ fetch, navigate, runQuery }),
    });
    await expect(client).rejects.toMatchObject({ kind: "auth", message: /account changed/i, expected: "acct-other", actual: "acct-1" });
    expect(fetch).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(runQuery).not.toHaveBeenCalled();
  });

  it("fails with auth when the browser is signed out", async () => {
    const client = connectInstagram({
      cdpUrl: "http://unused",
      dependencies: harness({ cookies: async () => [] }),
    });
    await expect(client).rejects.toMatchObject({ kind: "auth", message: /not signed in/i });
  });

  it("pages profile posts and normalizes the connection", async () => {
    const client = await connectInstagram({ cdpUrl: "http://unused", dependencies: harness() });
    const result = await client.profilePage(PROFILE, null);
    expect(result.posts).toEqual([{ code: "abc" }]);
    expect(result.cursor).toBeNull();
    expect(result.hasNext).toBe(false);
  });

  it("passes the cursor into the next page query", async () => {
    let variables: Record<string, unknown> | undefined;
    const client = await connectInstagram({
      cdpUrl: "http://unused",
      dependencies: harness({
        runQuery: async (_docId, values) => {
          variables = values;
          return page([], null, false);
        },
      }),
    });
    await client.profilePage(PROFILE, "cursor-1");
    expect(variables).toMatchObject({ username: "alice", after: "cursor-1" });
  });

  it("pages tagged posts with the observed tagged query and no username variable", async () => {
    let seen: { docId: string; variables: Record<string, unknown>; friendly: string } | undefined;
    const node = { code: "tagged1", user: { username: "bob" } };
    const client = await connectInstagram({
      cdpUrl: "http://unused",
      dependencies: harness({
        runQuery: async (docId, variables, friendly) => {
          seen = { docId, variables, friendly };
          return taggedResult([{ node }], "next", true);
        },
      }),
    });
    const result = await client.taggedPage(TAGGED, null);
    expect(result.posts).toEqual([node]);
    expect(result.cursor).toBe("next");
    expect(result.hasNext).toBe(true);
    expect(seen).toMatchObject({ docId: "456", friendly: "PolarisProfileTaggedTabContentQuery" });
    expect(seen?.variables).toMatchObject({ user_id: "42", count: 12 });
    expect(seen?.variables).not.toHaveProperty("username");
  });

  it("sends the tagged cursor on a later page and keeps the tagged operation name", async () => {
    let variables: Record<string, unknown> | undefined;
    const client = await connectInstagram({
      cdpUrl: "http://unused",
      dependencies: harness({
        runQuery: async (_docId, values) => {
          variables = values;
          return taggedResult([], null, false);
        },
      }),
    });
    const result = await client.taggedPage(TAGGED, "cursor-1");
    expect(variables).toMatchObject({ user_id: "42", after: "cursor-1" });
    expect(result.hasNext).toBe(false);
  });

  it("parks a tagged rate limit under the tagged operation", async () => {
    const client = await connectInstagram({
      cdpUrl: "http://unused",
      dependencies: harness({ runQuery: async () => outcome(429, {}) }),
    });
    const failure = await client.taggedPage(TAGGED, null).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(InstagramRequestFailure);
    expect(failure).toMatchObject({ kind: "rate_limit", operation: "profile.tagged" });
  });

  it("fails loudly on a tagged connection shape drift", async () => {
    const client = await connectInstagram({
      cdpUrl: "http://unused",
      dependencies: harness({ runQuery: async () => outcome(200, { status: 200, data: {} }) }),
    });
    await expect(client.taggedPage(TAGGED, null)).rejects.toMatchObject({ kind: "shape", operation: "profile.tagged" });
  });

  it("classifies a rate limit as parking with a retry hint", async () => {
    const client = await connectInstagram({
      cdpUrl: "http://unused",
      dependencies: harness({ runQuery: async () => outcome(429, {}) }),
    });
    const failure = await client.profilePage(PROFILE, null).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(InstagramRequestFailure);
    expect(failure).toMatchObject({ kind: "rate_limit", operation: "profile.posts" });
    expect(parksJob(failure as InstagramRequestFailure)).toBe(true);
  });

  it("passes the profile username into saved enumeration", async () => {
    let received: string | null = null;
    const client = await connectInstagram({
      cdpUrl: "http://unused",
      dependencies: harness({
        savedShortcodes: async (username) => { received = username; return []; },
      }),
    });
    await client.savedShortcodes(undefined, "example_saved_profile");
    expect(received).toBe("example_saved_profile");
  });

  it("fails loudly on a changed response shape", async () => {
    const client = await connectInstagram({
      cdpUrl: "http://unused",
      dependencies: harness({ runQuery: async () => outcome(200, { status: 200, data: {} }) }),
    });
    await expect(client.profilePage(PROFILE, null)).rejects.toMatchObject({ kind: "shape" });
  });

  it("builds a form body with the observed document id", () => {
    const body = new URLSearchParams(queryBody(PROFILE, "cursor-2"));
    expect(body.get("doc_id")).toBe("123");
    expect(body.get("fb_api_req_friendly_name")).toBe("PolarisProfilePostsQuery");
    expect(JSON.parse(body.get("variables") ?? "{}")).toMatchObject({ username: "alice", after: "cursor-2" });
  });

  it("passes the call signal into query and fallback fetch dependencies", async () => {
    const controller = new AbortController();
    let querySignal: AbortSignal | undefined;
    let fetchSignal: AbortSignal | undefined;
    const client = await connectInstagram({
      cdpUrl: "http://unused",
      dependencies: harness({
        runQuery: async (_docId, _variables, _friendly, requestSignal) => {
          querySignal = requestSignal;
          return undefined;
        },
        fetch: async (_url, _init, requestSignal) => {
          fetchSignal = requestSignal;
          return page([], null, false);
        },
      }),
    });
    await client.profilePage(PROFILE, null, controller.signal);
    expect(querySignal).toBe(controller.signal);
    expect(fetchSignal).toBe(controller.signal);
  });

  it("tolerates error entries that are not string messages", async () => {
    const client = await connectInstagram({
      cdpUrl: "http://unused",
      dependencies: harness({
        runQuery: async () => ({
          status: 200,
          text: JSON.stringify({ status: 500, data: {}, errors: ["oops", { message: 42 }], errorSummary: "summary" }),
          retryAfter: null,
        }),
      }),
    });
    await expect(client.profilePage(PROFILE, null)).rejects.toMatchObject({ kind: "unrecognized" });
  });

  it("keeps non-object edges instead of rejecting the page", async () => {
    const client = await connectInstagram({
      cdpUrl: "http://unused",
      dependencies: harness({
        runQuery: async () => ({
          status: 200,
          text: JSON.stringify({
            status: 200,
            data: {
              xdt_api__v1__feed__user_timeline_graphql_connection: {
                edges: [null, "x", { node: { code: "abc" } }],
                page_info: { has_next_page: false, end_cursor: null },
              },
            },
          }),
          retryAfter: null,
        }),
      }),
    });
    const result = await client.profilePage(PROFILE, null);
    expect(result.posts).toEqual([undefined, undefined, { code: "abc" }]);
  });

  it("stops a pending query when the call signal aborts", async () => {
    const controller = new AbortController();
    const client = await connectInstagram({
      cdpUrl: "http://unused",
      dependencies: harness({ runQuery: () => new Promise<never>(() => {}) }),
    });
    const pending = client.taggedPage(TAGGED, null, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ kind: "stopped" });
  });

  it("passes the call signal into tagged query capture", async () => {
    const controller = new AbortController();
    let navigateSignal: AbortSignal | undefined;
    let textSignal: AbortSignal | undefined;
    let emit: Parameters<InstagramClientDeps["onRequest"]>[0] | undefined;
    const body = new URLSearchParams({
      doc_id: "9",
      variables: "{}",
      fb_api_req_friendly_name: "PolarisProfileTaggedTabContentQuery",
    }).toString();
    const client = await connectInstagram({
      cdpUrl: "http://unused",
      dependencies: harness({
        navigate: async (_url, requestSignal) => { navigateSignal = requestSignal; },
        pageText: async (requestSignal) => {
          textSignal = requestSignal;
          emit?.({ url: "https://www.instagram.com/api/graphql", method: "POST", postData: body });
          return "";
        },
        onRequest: (listener) => { emit = listener; return () => {}; },
      }),
    });
    const session = await client.openTaggedProfile("alice", controller.signal);
    expect(session.query.docId).toBe("9");
    expect(navigateSignal).toBe(controller.signal);
    expect(textSignal).toBe(controller.signal);
  });

  it("stops before a request when the signal is aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const client = await connectInstagram({ cdpUrl: "http://unused", dependencies: harness(), signal: controller.signal });
    await expect(client.profilePage(PROFILE, null)).rejects.toMatchObject({ kind: "stopped" });
  });
});

describe("assertSavedPage", () => {
  const saved = "https://www.instagram.com/alice/saved/all-posts/";

  it("accepts posts on the Saved tab and an empty Saved tab", () => {
    expect(() => assertSavedPage(saved, "", 3)).not.toThrow();
    expect(() => assertSavedPage(saved, "Saved\nOnly you can see what you've saved", 0)).not.toThrow();
  });

  it("parks when Instagram shows another profile page or an unrecognized empty page", () => {
    const cases = [
      ["https://www.instagram.com/alice/", "Saved", 12],
      ["https://www.instagram.com/alice/", "Saved", 0],
      [saved, "Sorry, this page isn't available.", 0],
    ] as const;
    for (const [url, text, found] of cases) {
      let failure: unknown;
      try {
        assertSavedPage(url, text, found);
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(InstagramRequestFailure);
      expect(parksJob(failure as InstagramRequestFailure)).toBe(true);
    }
  });
});

describe("media credentials", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("fetches a media URL from page data without the Instagram session", async () => {
    let headers: Headers | undefined;
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      headers = new Headers(init.headers);
      return new Response(new Uint8Array([1]));
    });
    const client = await connectInstagram({ cdpUrl: "http://unused", dependencies: harnessWithoutFetchBytes() });
    await client.mediaBytes("https://attacker.example/media");
    expect([...headers!.keys()].sort()).toEqual(["accept", "referer"]);
  });
});

describe("media size limit", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("skips a declared oversized body before reading it", async () => {
    let read = false;
    vi.stubGlobal("fetch", async () => ({
      ok: true,
      headers: new Headers({ "content-length": "16" }),
      body: {
        getReader: () => { read = true; throw new Error("body should not be read"); },
        cancel: async () => {},
      },
    }));
    const client = await connectInstagram({ cdpUrl: "http://unused", dependencies: harnessWithoutFetchBytes() });
    await expect(client.mediaBytes("https://cdn/media", undefined, 8)).rejects.toBeInstanceOf(MediaTooLarge);
    expect(read).toBe(false);
  });

  it("stops a streamed body as soon as it passes the cap", async () => {
    const chunks = [new Uint8Array(4), new Uint8Array(4), new Uint8Array(4)];
    let cancelled = false;
    vi.stubGlobal("fetch", async () => ({
      ok: true,
      headers: new Headers(),
      body: {
        getReader: () => ({
          read: async () => chunks.length > 0
            ? { done: false, value: chunks.shift() }
            : { done: true, value: undefined },
          cancel: async () => { cancelled = true; },
        }),
        cancel: async () => { cancelled = true; },
      },
    }));
    const client = await connectInstagram({ cdpUrl: "http://unused", dependencies: harnessWithoutFetchBytes() });
    await expect(client.mediaBytes("https://cdn/media", undefined, 6)).rejects.toMatchObject({ bytes: 8 });
    expect(cancelled).toBe(true);
    expect(chunks).toHaveLength(1);
  });

  it("returns the full body when no cap is set", async () => {
    vi.stubGlobal("fetch", async () => new Response(new Uint8Array([1, 2, 3])));
    const client = await connectInstagram({ cdpUrl: "http://unused", dependencies: harnessWithoutFetchBytes() });
    expect(Array.from(await client.mediaBytes("https://cdn/media"))).toEqual([1, 2, 3]);
  });
});
