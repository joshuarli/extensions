import { Effect } from "effect";
import type { TansuClient } from "./client.ts";
import { ANY_HOST, type ImportSource, SourceError } from "./imports.ts";
import type { ImageDependencies } from "./page-images.ts";
import { MAX_PAGE_CHARACTERS, readPage } from "./page.ts";
import { readBody } from "./read-body.ts";

const PAGE_TIMEOUT_MS = 30_000,
  // The server's lease on an import lasts five minutes.
  IMPORT_TIMEOUT_MS = 4 * 60_000,
  META_CHARSET_BYTES = 1024,
  OPEN_PAGE = "Open the page and save it from the extension.",
  PRIVATE_SUFFIXES = [".local", ".localhost", ".internal", ".lan", ".home.arpa", ".ts.net"];

/**
 * Reads links to ordinary pages. Agents can save links, so the page is fetched as a stranger sees it:
 * without cookies, and never from a private network.
 */
export function createWebSource(
  client: TansuClient,
  dependencies: ImageDependencies & { readonly now: () => number },
): ImportSource {
  const fetch = publicFetch(dependencies.fetch);
  return {
    hosts: [ANY_HOST],
    read: Effect.fnUntraced(
      function* (url) {
        const snapshot = yield* fetchPage(url, fetch);
        return yield* readPage(client, snapshot, dependencies.now(), { fetch, toWebp: dependencies.toWebp }).pipe(
          Effect.mapError(({ message }) => new SourceError({ message: `${message} ${OPEN_PAGE}`, retryable: false })),
        );
      },
      Effect.timeoutOrElse({
        duration: IMPORT_TIMEOUT_MS,
        orElse: () => Effect.fail(new SourceError({ message: "The page took too long to copy.", retryable: true })),
      }),
    ),
  };
}

function fetchPage(url: URL, fetch: typeof globalThis.fetch) {
  return Effect.tryPromise({
    try: async (signal) => {
      const secure = new URL(url);
      if (secure.protocol === "http:") secure.protocol = "https:";
      const response = await fetch(secure, {
        headers: { Accept: "text/html,application/xhtml+xml" },
        signal: AbortSignal.any([signal, AbortSignal.timeout(PAGE_TIMEOUT_MS)]),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw statusError(response.status);
      }
      const type = response.headers.get("content-type") ?? "";
      if (!/^\s*(?:text\/html|application\/xhtml\+xml)\b/iu.test(type)) {
        await response.body?.cancel();
        throw new SourceError({ message: "The link does not lead to a web page.", retryable: false });
      }
      const body = await readBody(response, MAX_PAGE_CHARACTERS);
      return { html: decodeHtml(await body.arrayBuffer(), type), title: "", url: response.url || secure.href };
    },
    catch: (cause) =>
      cause instanceof SourceError
        ? cause
        : new SourceError({ message: cause instanceof Error ? cause.message : String(cause), retryable: true }),
  });
}

function statusError(status: number): SourceError {
  const retryable = status === 408 || status === 429 || status >= 500;
  return new SourceError({
    message: `The site answered with HTTP ${status}.${retryable ? "" : ` ${OPEN_PAGE}`}`,
    retryable,
  });
}

function decodeHtml(bytes: ArrayBuffer, contentType: string): string {
  const start = new TextDecoder("latin1").decode(bytes.slice(0, META_CHARSET_BYTES)),
    charset = /charset\s*=\s*["']?([\w-]+)/iu;
  for (const label of [charset.exec(contentType)?.[1], charset.exec(start)?.[1]]) {
    if (!label) continue;
    try {
      return new TextDecoder(label).decode(bytes);
    } catch {
      continue;
    }
  }
  return new TextDecoder().decode(bytes);
}

function publicFetch(fetch: typeof globalThis.fetch): typeof globalThis.fetch {
  return async (input, init) => {
    requirePublic(input instanceof Request ? input.url : String(input));
    const response = await fetch(input, { ...init, credentials: "omit", cache: "no-store" });
    if (response.url) requirePublic(response.url);
    return response;
  };
}

function requirePublic(address: string): void {
  const url = new URL(address);
  if (url.protocol !== "https:" || !isPublicHost(url.hostname)) {
    throw new SourceError({ message: `The address is not on the public web. ${OPEN_PAGE}`, retryable: false });
  }
}

export function isPublicHost(hostname: string): boolean {
  const host = hostname.replace(/\.$/u, "");
  return host.includes(".") && !/^[\d.]+$/u.test(host) && !host.startsWith("[") &&
    !PRIVATE_SUFFIXES.some((suffix) => host.endsWith(suffix));
}
