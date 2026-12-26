import { Effect, Schema } from "effect";
import init, { parse_page } from "../vendor/defuddle-wasm/defuddle_wasm.js";
import { type IngestItem, type TansuClient, TansuError } from "./client.ts";
import { escapeText } from "./markdown.ts";
import { copyPageImages, type ImageDependencies, toWebp } from "./page-images.ts";

export const MAX_PAGE_CHARACTERS = 8 * 1024 * 1024;

const SnapshotSchema = Schema.Struct({ html: Schema.String, title: Schema.String, url: Schema.String }),
  ArticleSchema = Schema.fromJsonString(
    Schema.Struct({
      content_markdown: Schema.NullOr(Schema.String),
      title: Schema.String,
      author: Schema.String,
      published: Schema.String,
      domain: Schema.String,
    }),
  );

export type PageSnapshot = Schema.Schema.Type<typeof SnapshotSchema>;
export type Article = Schema.Schema.Type<typeof ArticleSchema>;

export class PageError extends Schema.TaggedError<PageError>()("PageError", {
  message: Schema.String,
}) {}

export const savePage = Effect.fnUntraced(function* (client: TansuClient, tabId: number) {
  const snapshot = yield* readTab(tabId),
    item = yield* readPage(client, snapshot, Date.now(), { fetch: globalThis.fetch.bind(globalThis), toWebp }),
    outcome = yield* client.saveItem(item);
  if (outcome.kind === "rejected") return yield* Effect.fail(new TansuError({ message: outcome.message }));
  if (outcome.kind === "deleted") {
    return yield* Effect.fail(new TansuError({ message: "You deleted this page's note, so it was not saved again." }));
  }
});

/** Uploads the page's pictures and returns the note that shows them. */
export const readPage = Effect.fnUntraced(function* (
  client: TansuClient,
  snapshot: PageSnapshot,
  capturedAtMs: number,
  dependencies: ImageDependencies,
) {
  const article = yield* readArticle(snapshot),
    markdown = yield* copyPageImages(client, article.content_markdown ?? "", snapshot.url, dependencies);
  return pageItem({ ...article, content_markdown: markdown }, snapshot, capturedAtMs);
});

function readTab(tabId: number) {
  return Effect.tryPromise({
    try: async () => {
      const [frame] = await chrome.scripting.executeScript({
        target: { tabId },
        world: "ISOLATED",
        func: () => ({ html: document.documentElement.outerHTML, title: document.title, url: location.href }),
      });
      return Schema.decodeUnknownSync(SnapshotSchema)(frame?.result);
    },
    catch: () => new PageError({ message: "Chrome does not let extensions read this page." }),
  });
}

function readArticle(snapshot: PageSnapshot) {
  return Effect.tryPromise({
    try: async () => {
      if (snapshot.html.length > MAX_PAGE_CHARACTERS) throw new Error("The page is too large to save.");
      await init();
      return Schema.decodeUnknownSync(ArticleSchema)(parse_page(snapshot.html, snapshot.url, ""));
    },
    catch: (cause) => new PageError({ message: cause instanceof Error ? cause.message : String(cause) }),
  }).pipe(
    Effect.filterOrFail(
      (article) => Boolean(article.content_markdown?.trim()),
      () => new PageError({ message: "This page has no readable text." }),
    ),
  );
}

export function pageItem(article: Article, snapshot: PageSnapshot, capturedAtMs: number): IngestItem {
  const url = new URL(snapshot.url);
  url.hash = "";
  const title = (article.title || snapshot.title).trim() || url.hostname,
    heading = `# ${escapeText(title)}`,
    facts = [
      `[Read on ${escapeText(article.domain || url.hostname)}](<${url.href}>)`,
      ...[article.author, article.published].filter((fact) => fact.trim()).map(escapeText),
    ];
  return {
    source: "web",
    externalId: url.href,
    title,
    url: url.href,
    capturedAtMs,
    markdown: `${heading}\n\n${facts.join(" · ")}\n\n${withoutHeading(article.content_markdown ?? "", title)}\n`,
  };
}

/** Some extractors repeat the title as the first line of the text. */
function withoutHeading(markdown: string, title: string): string {
  const text = markdown.trim(),
    [first = ""] = text.split("\n", 1);
  return first.startsWith("# ") && first.slice(2).trim() === title ? text.slice(first.length).trim() : text;
}
