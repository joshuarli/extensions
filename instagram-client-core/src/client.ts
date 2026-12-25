import { Schema } from "effect";
import type { Page } from "playwright";
import { resolveBackend } from "../../instagram-archive-cli/src/backend.ts";
import {
  connectInstagramPage,
  isDetachedError,
  pageFetch,
  type FetchOutcome,
  type InstagramPageConnection,
  type ObservedRequest,
} from "./browser.ts";
import { captureProfileQuery, captureTaggedQuery, queryBody, type ProfileSession } from "./capture.ts";
import { InstagramRequestFailure, parksJob } from "./failures.ts";
import { FeedConnectionSchema, GraphQLDataSchema, GraphQLResponseSchema } from "./graphql.ts";
import { parseDashTracks, shortcodeToMediaId } from "./hq.ts";
import { parsePostMedia, PostMediaUnavailable, type PageMedia } from "./post-media.ts";

export type { PageMedia } from "./post-media.ts";
export { PostMediaUnavailable } from "./post-media.ts";
import {
  GRAPHQL_PATH,
  INSTAGRAM_OPERATIONS,
  PROFILE_CONNECTION_KEY,
  PROFILE_QUERY_NAME,
  TAGGED_CONNECTION_KEY,
  TAGGED_QUERY_NAME,
  followingPath,
  mediaInfoPath,
  profileInfoPath,
  SAVED_PATH,
} from "./operations.ts";
import { sessionFromCookies, sessionHeaders, type CookieInput, type InstagramSession } from "./session.ts";

export class MediaTooLarge extends Error {
  readonly bytes: number;

  constructor(bytes: number) {
    super("Media exceeds the size limit (" + bytes + " bytes).");
    this.bytes = bytes;
    this.name = "MediaTooLarge";
  }
}

export interface InstagramClientDeps {
  cookies(): Promise<readonly CookieInput[]>;
  navigate(url: string, signal?: AbortSignal): Promise<void>;
  pageText(signal?: AbortSignal): Promise<string>;
  onRequest(listener: (request: ObservedRequest) => void): () => void;
  fetch(url: string, init: { method?: string; headers?: Record<string, string>; body?: string }, signal?: AbortSignal): Promise<FetchOutcome>;
  runQuery(docId: string, variables: Record<string, unknown>, friendly: string, signal?: AbortSignal): Promise<FetchOutcome | undefined>;
  savedShortcodes(username: string | null, signal: AbortSignal): Promise<readonly string[]>;
  postPage(shortcode: string, signal?: AbortSignal): Promise<readonly PageMedia[]>;
  fetchBytes(url: string, maxBytes?: number, signal?: AbortSignal): Promise<Uint8Array>;
  capture(url: string, onBytes: (bytes: Uint8Array) => void): () => void;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

export interface ConnectInstagramOptions {
  cdpUrl?: string | undefined;
  backend?: string | undefined;
  session?: string | undefined;
  expectedAccountId?: string | undefined;
  signal?: AbortSignal | undefined;
  onStatus?: ((message: string) => void) | undefined;
  dependencies?: Partial<InstagramClientDeps> | undefined;
  maxRetries?: number | undefined;
  retryBaseMs?: number | undefined;
}

export interface ProfilePostsPage {
  readonly posts: readonly unknown[];
  readonly cursor: string | null;
  readonly hasNext: boolean;
}

export interface InstagramClient {
  readonly accountId: string;
  readonly session: InstagramSession;
  readonly operations: typeof INSTAGRAM_OPERATIONS;
  navigate(url: string, signal?: AbortSignal): Promise<void>;
  scrollToBottom(signal?: AbortSignal): Promise<void>;
  observeRequests(listener: (request: ObservedRequest) => void): () => void;
  query(docId: string, variables: Record<string, unknown>, friendly: string, operation?: string, signal?: AbortSignal): Promise<Record<string, unknown>>;
  openProfile(username: string, signal?: AbortSignal): Promise<ProfileSession>;
  profilePage(profile: ProfileSession, cursor: string | null, signal?: AbortSignal): Promise<ProfilePostsPage>;
  openTaggedProfile(username: string, signal?: AbortSignal): Promise<ProfileSession>;
  taggedPage(profile: ProfileSession, cursor: string | null, signal?: AbortSignal): Promise<ProfilePostsPage>;
  profileInfo(username: string, signal?: AbortSignal): Promise<string>;
  mediaInfo(mediaId: string, signal?: AbortSignal): Promise<unknown>;
  savedShortcodes(signal?: AbortSignal, username?: string | null): Promise<readonly string[]>;
  postPage(shortcode: string, signal?: AbortSignal): Promise<readonly PageMedia[]>;
  followingPage(userId: string, cursor: string | null, signal?: AbortSignal): Promise<{ readonly users: readonly unknown[]; readonly cursor: string | null }>;
  hqTracks(shortcode: string, signal?: AbortSignal): Promise<{ readonly videoUrl: string; readonly audioUrl: string } | null>;
  mediaBytes(url: string, signal?: AbortSignal, maxBytes?: number): Promise<Uint8Array>;
  capture(url: string, onBytes: (bytes: Uint8Array) => void): () => void;
  close(): Promise<void>;
}

const QUERY_SCRIPT = `async (docId, variables, friendly) => {
  const token = (name) => {
    try {
      const value = require(name);
      return value && typeof value === "object" ? value.token || null : null;
    } catch { return null; }
  };
  const dtsg = token("DTSGInitData");
  const lsd = token("LSD");
  const csrf = (document.cookie.match(/(?:^|; )csrftoken=([^;]*)/) || [])[1] || null;
  if (!dtsg || !lsd || !csrf) return { status: 0, error: "Instagram page tokens are unavailable", retryAfter: null };
  const body = new URLSearchParams({
    doc_id: docId,
    variables: JSON.stringify(variables),
    fb_api_caller_class: "RelayModern",
    fb_api_req_friendly_name: friendly,
    server_timestamps: "true",
    fb_dtsg: dtsg,
    lsd
  });
  try {
    const response = await fetch("/api/graphql", {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-CSRFToken": csrf,
        "X-FB-Friendly-Name": friendly,
        "X-FB-LSD": lsd,
        "X-IG-App-ID": "936619743392459",
        "X-ASBD-ID": "359341"
      },
      body
    });
    const text = await response.text();
    if (!response.ok) return { status: response.status, error: text.slice(0, 500), retryAfter: response.headers.get("retry-after") };
    const payload = JSON.parse(text);
    return { status: response.status, text: JSON.stringify({ status: response.status, data: payload.data || null, errors: payload.errors || [], errorSummary: payload.errorSummary || null }), retryAfter: null };
  } catch (error) { return { status: 0, error: String(error), retryAfter: null }; }
}`;

export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new InstagramRequestFailure("stopped", "Stopped by user.", "session"));
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new InstagramRequestFailure("stopped", "Stopped by user.", "session"));
    };
    const timer = setTimeout(() => { signal.removeEventListener("abort", onAbort); resolve(); }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function abortable<T>(operation: Promise<T>, requestSignal: AbortSignal): Promise<T> {
  if (requestSignal.aborted) return Promise.reject(new InstagramRequestFailure("stopped", "Stopped by user.", "session"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      requestSignal.removeEventListener("abort", onAbort);
      reject(new InstagramRequestFailure("stopped", "Stopped by user.", "session"));
    };
    requestSignal.addEventListener("abort", onAbort, { once: true });
    operation.then(
      (value) => { requestSignal.removeEventListener("abort", onAbort); resolve(value); },
      (error: unknown) => { requestSignal.removeEventListener("abort", onAbort); reject(error); },
    );
  });
}

export function assertSavedPage(url: string, text: string, found: number): void {
  if (!/\/saved\//u.test(new URL(url).pathname + "/")) {
    throw new InstagramRequestFailure("unrecognized", "Instagram opened another page instead of the Saved tab.", "saved");
  }
  if (found === 0 && !/\bsaved\b/iu.test(text)) {
    throw new InstagramRequestFailure("unrecognized", "Instagram showed no posts and no recognizable Saved tab.", "saved");
  }
}

function errorMessage(value: unknown): string {
  if (typeof value !== "object" || value === null || !("message" in value)) return "";
  const message = (value as { message?: unknown }).message;
  return typeof message === "string" ? message : "";
}

function edgeNode(value: unknown): unknown {
  if (typeof value !== "object" || value === null || !("node" in value)) return undefined;
  return (value as { node: unknown }).node;
}

function retryAfterSeconds(value: string | null): number {
  if (value === null || value.trim() === "") return 60;
  const numeric = Number(value);
  if (Number.isFinite(numeric)) return Math.max(0, numeric);
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, (at - Date.now()) / 1000) : 60;
}

function queryVariables(profile: ProfileSession, cursor: string | null): Record<string, unknown> {
  const variables: Record<string, unknown> = { ...profile.query.variables, username: profile.username };
  delete variables["after"];
  delete variables["before"];
  if (cursor !== null) variables["after"] = cursor;
  return variables;
}

function taggedQueryVariables(profile: ProfileSession, cursor: string | null): Record<string, unknown> {
  const variables: Record<string, unknown> = { ...profile.query.variables };
  delete variables["after"];
  delete variables["before"];
  if (cursor !== null) variables["after"] = cursor;
  return variables;
}

function taggedQueryBody(profile: ProfileSession, cursor: string | null): string {
  return new URLSearchParams({
    doc_id: profile.query.docId,
    variables: JSON.stringify(taggedQueryVariables(profile, cursor)),
    fb_api_caller_class: "RelayModern",
    fb_api_req_friendly_name: TAGGED_QUERY_NAME,
    server_timestamps: "true",
  }).toString();
}

export async function connectInstagram(options: ConnectInstagramOptions = {}): Promise<InstagramClient> {
  const resolved = resolveBackend({
    backend: options.backend,
    session: options.session,
    cdpUrl: options.cdpUrl,
  });
  const signal = options.signal ?? new AbortController().signal;
  const maxRetries = options.maxRetries ?? 3;
  const retryBaseMs = options.retryBaseMs ?? 500;
  const report = options.onStatus ?? (() => {});

  let connection: InstagramPageConnection | undefined;
  if (options.dependencies?.cookies === undefined) {
    connection = await connectInstagramPage(resolved.cdpUrl);
  }
  const fetcher = connection === undefined ? undefined : pageFetch(connection, signal);
  function requirePage(): InstagramPageConnection {
    if (connection === undefined) {
      throw new InstagramRequestFailure("transport", "No Instagram browser connection is available.", "session");
    }
    return connection;
  }
  async function onPage<T>(operation: (page: Page) => Promise<T>, requestSignal: AbortSignal): Promise<T> {
    const run = (): Promise<T> => abortable(operation(requirePage().page), requestSignal);
    try {
      return await run();
    } catch (error) {
      if (requestSignal.aborted || connection === undefined || !isDetachedError(error)) throw error;
      await connection.reattach();
      return run();
    }
  }
  let session: InstagramSession;
  const deps: InstagramClientDeps = {
    cookies: options.dependencies?.cookies ?? (() => requirePage().cookies()),
    navigate: options.dependencies?.navigate ?? (async (url, requestSignal = signal) => {
      await onPage((page) => page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 }).then(() => undefined), requestSignal);
    }),
    pageText: options.dependencies?.pageText ?? ((requestSignal = signal) =>
      onPage((page) => page.evaluate(() => document.body.innerText), requestSignal)),
    onRequest: options.dependencies?.onRequest ?? ((listener) => {
      const forward = (request: { url(): string; method(): string; postData(): string | null }): void => {
        listener({
          url: request.url(),
          method: request.method(),
          postData: request.postData() ?? undefined,
        });
      };
      requirePage().page.on("request", forward);
      return () => { requirePage().page.off("request", forward); };
    }),
    fetch: options.dependencies?.fetch ?? (async (url, init, requestSignal = signal) => {
      if (fetcher === undefined) throw new InstagramRequestFailure("transport", "No Instagram fetch is available.", "session");
      return fetcher.fetch(url, init, requestSignal);
    }),
    savedShortcodes: options.dependencies?.savedShortcodes ?? (async (username, requestSignal) => {
      const path = username === null || username === undefined ? SAVED_PATH : "/" + encodeURIComponent(username) + SAVED_PATH;
      await deps.navigate("https://www.instagram.com" + path, requestSignal);
      await requirePage().page.waitForSelector('a[href*="/p/"],a[href*="/reel/"]', { timeout: 10_000 }).catch(() => {});
      const text = await deps.pageText(requestSignal);
      if (/log in|sign in/iu.test(text) && !/saved/iu.test(text)) {
        throw new InstagramRequestFailure("auth", "Instagram saved collection requires a signed-in browser.", "saved");
      }
      const seen = new Set<string>();
      let stale = 0;
      for (let attempt = 0; attempt < 150; attempt++) {
        if (requestSignal.aborted) throw new InstagramRequestFailure("stopped", "Stopped by user.", "saved");
        const codes = await requirePage().page.evaluate(() =>
          Array.from(document.querySelectorAll('a[href*="/p/"],a[href*="/reel/"]'))
            .map((anchor) => {
              const match = /\/(?:p|reel)\/([A-Za-z0-9_-]+)/u.exec(anchor.getAttribute("href") ?? "");
              return match?.[1] ?? null;
            })
            .filter((code): code is string => code !== null));
        const before = seen.size;
        for (const code of codes) seen.add(code);
        stale = seen.size === before ? stale + 1 : 0;
        if (stale >= 8) break;
        await onPage((page) => page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)).then(() => undefined), requestSignal);
        await deps.sleep(500, requestSignal);
      }
      assertSavedPage(requirePage().page.url(), await deps.pageText(requestSignal), seen.size);
      return [...seen];
    }),
    postPage: options.dependencies?.postPage ?? (async (shortcode, requestSignal = signal) => {
      await deps.navigate("https://www.instagram.com/p/" + encodeURIComponent(shortcode) + "/", requestSignal);
      const scripts = await onPage((page) => page.evaluate(() =>
        Array.from(document.querySelectorAll("script[data-sjs]")).map((script) => script.textContent ?? "")), requestSignal);
      const media = parsePostMedia(scripts, shortcode);
      if (media.length === 0) throw new PostMediaUnavailable(shortcode);
      return media;
    }),
    runQuery: options.dependencies?.runQuery ?? (async (docId, variables, friendly, requestSignal = signal) => {
      const result = await onPage((page) => page.evaluate(
        ({ script, docId: id, variables: values, friendly: name }) => {
          const fn = new Function("return " + script)() as (d: string, v: unknown, f: string) => Promise<unknown>;
          return fn(id, values, name);
        },
        { script: QUERY_SCRIPT, docId, variables, friendly },
      ), requestSignal);
      return result === undefined || result === null ? undefined : result as FetchOutcome;
    }),
    fetchBytes: options.dependencies?.fetchBytes ?? (async (url, maxBytes = 0, requestSignal = signal) => {
      const response = await fetch(url, {
        headers: { Accept: "*/*", Referer: "https://www.instagram.com/" },
        signal: requestSignal,
      });
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        throw new Error("HTTP " + response.status);
      }
      const declared = Number(response.headers.get("content-length"));
      if (maxBytes > 0 && Number.isFinite(declared) && declared > maxBytes) {
        void response.body?.cancel().catch(() => {});
        throw new MediaTooLarge(declared);
      }
      const reader = response.body?.getReader();
      if (reader === undefined) throw new Error("empty response body");
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value === undefined) continue;
          if (requestSignal.aborted) throw new InstagramRequestFailure("stopped", "Stopped by user.", "media.download");
          if (maxBytes > 0 && total + value.byteLength > maxBytes) throw new MediaTooLarge(total + value.byteLength);
          chunks.push(value);
          total += value.byteLength;
        }
      } finally {
        void reader.cancel().catch(() => {});
      }
      const bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return bytes;
    }),
    capture: options.dependencies?.capture ?? ((url, onBytes) => requirePage().capture(url, onBytes)),
    sleep: options.dependencies?.sleep ?? abortableSleep,
  };

  try {
    session = sessionFromCookies(await deps.cookies());
    if (options.expectedAccountId !== undefined && session.accountId !== options.expectedAccountId) {
      throw new InstagramRequestFailure("auth",
        "The signed-in Instagram account changed. Expected " + options.expectedAccountId
        + " but found " + session.accountId + ". No data was saved.", "session");
    }
  } catch (error) {
    await connection?.close().catch(() => {});
    throw error;
  }

  async function request(
    url: string,
    init: { method?: string; headers?: Record<string, string>; body?: string },
    operation: string,
    requestSignal: AbortSignal = signal,
  ): Promise<FetchOutcome> {
    let attempt = 0;
    for (;;) {
      if (requestSignal.aborted) throw new InstagramRequestFailure("stopped", "Stopped by user.", operation);
      let outcome: FetchOutcome;
      try {
        outcome = await abortable(deps.fetch(url, init, requestSignal), requestSignal);
      } catch (error) {
        if (error instanceof InstagramRequestFailure) throw error;
        if (requestSignal.aborted) throw new InstagramRequestFailure("stopped", "Stopped by user.", operation);
        if (attempt >= maxRetries) throw new InstagramRequestFailure("transport", "Instagram request failed: " + String(error), operation);
        await abortable(deps.sleep(retryBaseMs * (2 ** attempt++), requestSignal), requestSignal);
        continue;
      }
      if (outcome.status === 429) {
        const retryAfterMs = Math.round(retryAfterSeconds(outcome.retryAfter) * 1000);
        throw new InstagramRequestFailure("rate_limit",
          "Instagram rate limited " + operation + ". Retry after " + Math.round(retryAfterMs / 1000) + "s.", operation, retryAfterMs);
      }
      if (outcome.status === 401 || outcome.status === 403) {
        throw new InstagramRequestFailure("auth", "Instagram rejected the session for " + operation + ".", operation);
      }
      if (outcome.status === 0 || outcome.status >= 500) {
        if (attempt >= maxRetries) {
          throw new InstagramRequestFailure("transport", `Instagram ${operation} failed after retries (HTTP ${outcome.status}).`, operation);
        }
        report(`Instagram ${operation} paused after HTTP ${outcome.status}; retrying.`);
        await abortable(deps.sleep(retryBaseMs * (2 ** attempt++), requestSignal), requestSignal);
        continue;
      }
      return outcome;
    }
  }

  function json(outcome: FetchOutcome, operation: string): Record<string, unknown> {
    if (outcome.status < 200 || outcome.status >= 300) {
      throw new InstagramRequestFailure("unrecognized", `Instagram ${operation} returned HTTP ${outcome.status}.`, operation);
    }
    let value: unknown;
    try {
      value = JSON.parse(outcome.text);
    } catch {
      throw new InstagramRequestFailure("shape", `Instagram ${operation} returned a non-JSON response.`, operation);
    }
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new InstagramRequestFailure("shape", `Instagram ${operation} returned a non-object response.`, operation);
    }
    return value as Record<string, unknown>;
  }

  async function graphQuery(
    docId: string,
    variables: Record<string, unknown>,
    friendly: string,
    operation: string,
    requestSignal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    if (requestSignal.aborted) throw new InstagramRequestFailure("stopped", "Stopped by user.", operation);
    const observed = await abortable(deps.runQuery(docId, variables, friendly, requestSignal), requestSignal);
    const outcome: FetchOutcome = observed ?? await request("https://www.instagram.com" + GRAPHQL_PATH, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-CSRFToken": session.cookies["csrftoken"] ?? "",
        "X-IG-App-ID": "936619743392459",
        "X-ASBD-ID": "359341",
        Referer: "https://www.instagram.com/",
      },
      body: new URLSearchParams({
        doc_id: docId,
        variables: JSON.stringify(variables),
        fb_api_caller_class: "RelayModern",
        fb_api_req_friendly_name: friendly,
        server_timestamps: "true",
      }).toString(),
    }, operation, requestSignal);
    const payload = json(outcome, operation);
    const errors = payload["errors"];
    if (Array.isArray(errors) && errors.length > 0) {
      const detail = errors.map(errorMessage).filter((message) => message !== "").slice(0, 2).join("; ");
      throw new InstagramRequestFailure("unrecognized", "Instagram " + operation + " failed: " + (detail || "unknown error"), operation);
    }
    const data = payload["data"];
    if (data === null || typeof data !== "object" || Array.isArray(data)) {
      throw new InstagramRequestFailure("shape", "Instagram " + operation + " had no data.", operation);
    }
    if (requestSignal.aborted) throw new InstagramRequestFailure("stopped", "Stopped by user.", operation);
    return data as Record<string, unknown>;
  }

  function connectionPage(outcome: FetchOutcome, operation: string, connectionKey: string): ProfilePostsPage {
    if (outcome.status === 429) {
      throw new InstagramRequestFailure("rate_limit", "Instagram rate limited " + operation + ".", operation, 60_000);
    }
    let value: unknown;
    try {
      value = JSON.parse(outcome.text);
    } catch {
      throw new InstagramRequestFailure("shape", "Instagram " + operation + " returned a non-JSON response.", operation);
    }
    let payload: Schema.Schema.Type<typeof GraphQLResponseSchema>;
    try {
      payload = Schema.decodeUnknownSync(GraphQLResponseSchema)(value);
    } catch {
      throw new InstagramRequestFailure("shape", "Instagram " + operation + " returned an unrecognized response.", operation);
    }
    if (payload.status === 429) {
      throw new InstagramRequestFailure("rate_limit", "Instagram rate limited " + operation + ".", operation, 60_000);
    }
    if (payload.status !== 200) {
      const detail = (payload.errors ?? []).map(errorMessage)
        .filter((message) => message !== "").slice(0, 2).join("; ");
      throw new InstagramRequestFailure("unrecognized", "Instagram query failed for " + operation + ": " + (detail || String(payload.errorSummary ?? "unknown error")), operation);
    }
    if (payload.data === null) {
      throw new InstagramRequestFailure("shape", "Instagram query had no data for " + operation + ".", operation);
    }
    let data: Record<string, unknown>;
    try {
      data = Schema.decodeUnknownSync(GraphQLDataSchema)(payload.data);
    } catch {
      throw new InstagramRequestFailure("shape", "Instagram query had no data for " + operation + ".", operation);
    }
    let connection: Schema.Schema.Type<typeof FeedConnectionSchema>;
    try {
      connection = Schema.decodeUnknownSync(FeedConnectionSchema)(data[connectionKey]);
    } catch {
      throw new InstagramRequestFailure("shape", "Instagram query had no feed connection for " + operation + ".", operation);
    }
    return {
      posts: connection.edges.map(edgeNode),
      cursor: connection.page_info.end_cursor,
      hasNext: connection.page_info.has_next_page,
    };
  }

  function authHeadersFor(username: string, suffix = ""): Record<string, string> {
    return {
      "X-CSRFToken": session.cookies["csrftoken"] ?? "",
      "X-IG-App-ID": "936619743392459",
      "X-ASBD-ID": "359341",
      Referer: "https://www.instagram.com/" + encodeURIComponent(username) + "/" + suffix,
    };
  }

  async function mediaInfo(mediaId: string, requestSignal: AbortSignal): Promise<unknown> {
    const outcome = await request("https://www.instagram.com" + mediaInfoPath(mediaId), {}, "media.info", requestSignal);
    if (requestSignal.aborted) throw new InstagramRequestFailure("stopped", "Stopped by user.", "media.info");
    return json(outcome, "media.info");
  }

  return {
    accountId: session.accountId,
    session,
    operations: INSTAGRAM_OPERATIONS,
    navigate: (url, requestSignal = signal) => abortable(deps.navigate(url, requestSignal), requestSignal),
    scrollToBottom: (requestSignal = signal) => onPage(
      (page) => page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)).then(() => undefined),
      requestSignal,
    ),
    observeRequests: deps.onRequest,
    query: (docId, variables, friendly, operation = "graphql", requestSignal = signal) =>
      graphQuery(docId, variables, friendly, operation, requestSignal),
    async openProfile(username, requestSignal = signal) {
      return captureProfileQuery({
        navigate: (url, captureSignal) => abortable(deps.navigate(url, captureSignal), captureSignal ?? requestSignal),
        pageText: (captureSignal) => abortable(deps.pageText(captureSignal), captureSignal ?? requestSignal),
        onRequest: deps.onRequest,
      }, username, requestSignal);
    },
    async profilePage(profile, cursor, requestSignal = signal) {
      if (requestSignal.aborted) throw new InstagramRequestFailure("stopped", "Stopped by user.", "profile.posts");
      const paged = await abortable(deps.runQuery(profile.query.docId, queryVariables(profile, cursor), PROFILE_QUERY_NAME, requestSignal), requestSignal);
      const outcome: FetchOutcome = paged ?? await request("https://www.instagram.com" + GRAPHQL_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", ...authHeadersFor(profile.username) },
        body: queryBody(profile, cursor),
      }, "profile.posts", requestSignal);
      return connectionPage(outcome, "profile.posts", PROFILE_CONNECTION_KEY);
    },
    async openTaggedProfile(username, requestSignal = signal) {
      return captureTaggedQuery({
        navigate: (url, captureSignal) => abortable(deps.navigate(url, captureSignal), captureSignal ?? requestSignal),
        pageText: (captureSignal) => abortable(deps.pageText(captureSignal), captureSignal ?? requestSignal),
        onRequest: deps.onRequest,
      }, username, requestSignal);
    },
    async taggedPage(profile, cursor, requestSignal = signal) {
      if (requestSignal.aborted) throw new InstagramRequestFailure("stopped", "Stopped by user.", "profile.tagged");
      const paged = await abortable(deps.runQuery(profile.query.docId, taggedQueryVariables(profile, cursor), TAGGED_QUERY_NAME, requestSignal), requestSignal);
      const outcome: FetchOutcome = paged ?? await request("https://www.instagram.com" + GRAPHQL_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", ...authHeadersFor(profile.username, "tagged/") },
        body: taggedQueryBody(profile, cursor),
      }, "profile.tagged", requestSignal);
      return connectionPage(outcome, "profile.tagged", TAGGED_CONNECTION_KEY);
    },
    async profileInfo(username, requestSignal = signal) {
      const outcome = await request("https://www.instagram.com" + profileInfoPath(username), {}, "profile.info", requestSignal);
      const payload = json(outcome, "profile.info");
      const data = payload["data"] as Record<string, unknown> | undefined;
      const user = data?.["user"] as Record<string, unknown> | undefined;
      const id = user?.["id"];
      if (typeof id !== "string" || id === "") {
        throw new InstagramRequestFailure("shape", "Instagram profile info had no user id.", "profile.info");
      }
      if (requestSignal.aborted) throw new InstagramRequestFailure("stopped", "Stopped by user.", "profile.info");
      return id;
    },
    async mediaInfo(mediaId, requestSignal = signal) {
      return mediaInfo(mediaId, requestSignal);
    },
    async savedShortcodes(requestSignal = signal, username = null) {
      if (requestSignal.aborted) throw new InstagramRequestFailure("stopped", "Stopped by user.", "saved");
      return abortable(deps.savedShortcodes(username, requestSignal), requestSignal);
    },
    async postPage(shortcode, requestSignal = signal) {
      if (requestSignal.aborted) throw new InstagramRequestFailure("stopped", "Stopped by user.", "media.download");
      return abortable(deps.postPage(shortcode, requestSignal), requestSignal);
    },
    async followingPage(userId, cursor, requestSignal = signal) {
      const url = "https://www.instagram.com" + followingPath(userId, cursor);
      const outcome = await request(url, { headers: sessionHeaders(session, "https://www.instagram.com/" + userId + "/") }, "following", requestSignal);
      const payload = json(outcome, "following");
      if (requestSignal.aborted) throw new InstagramRequestFailure("stopped", "Stopped by user.", "following");
      const users = Array.isArray(payload["users"]) ? payload["users"] : [];
      const next = payload["next_max_id"];
      return { users, cursor: typeof next === "string" && next !== "" ? next : null };
    },
    async hqTracks(shortcode, requestSignal = signal) {
      if (requestSignal.aborted) throw new InstagramRequestFailure("stopped", "Stopped by user.", "media.info");
      let mediaId: string;
      try {
        mediaId = shortcodeToMediaId(shortcode);
      } catch {
        return null;
      }
      let payload: Record<string, unknown>;
      try {
        payload = await mediaInfo(mediaId, requestSignal) as Record<string, unknown>;
      } catch (error) {
        if (error instanceof InstagramRequestFailure && parksJob(error) && error.kind !== "unrecognized") throw error;
        return null;
      }
      const items = Array.isArray(payload["items"]) ? payload["items"] : [];
      const item = items[0] as Record<string, unknown> | undefined;
      const manifest = item?.["video_dash_manifest"];
      if (typeof manifest !== "string" || manifest === "") return null;
      return parseDashTracks(manifest);
    },
    async mediaBytes(url, requestSignal = signal, maxBytes = 0) {
      if (requestSignal.aborted) throw new InstagramRequestFailure("stopped", "Stopped by user.", "media.download");
      return abortable(deps.fetchBytes(url, maxBytes, requestSignal), requestSignal);
    },
    capture: deps.capture,
    close: async () => {
      await connection?.close().catch((error: unknown) => {
        report("Could not close the Instagram browser connection: " + String(error));
      });
    },
  };
}
