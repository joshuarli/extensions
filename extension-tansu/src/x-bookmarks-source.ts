import { Effect, Schema } from "effect";
import { graphqlRequest, RequestFailure } from "../../x-archive-core/src/api.ts";
import type { Credentials } from "../../x-archive-core/src/capture.ts";
import { type Bookmark, parseTimeline } from "../../x-archive-core/src/parser.ts";
import type { XSessionProvider } from "../../x-archive-core/src/session.ts";
import type { IngestItem } from "./client.ts";
import { escapeLines, escapeText, isWebAddress, markdownLink, shortTitle } from "./markdown.ts";
import { copyPageImages, type ImageDependencies } from "./page-images.ts";
import { PullError, type ScheduledSource } from "./sources.ts";

const NAME = "x-bookmarks",
  PAGE_SIZE = 100,
  MAX_EMPTY_PAGES = 3,
  EVERY_MINUTES = 60,
  RETRY_MINUTES = 5,
  WAIT = "Nothing. The next attempt starts by itself.",
  OPEN_BOOKMARKS = "Open https://x.com/i/bookmarks once in this browser.",
  CursorSchema = Schema.fromJsonString(
    Schema.Struct({
      account: Schema.String,
      /** The page to continue from, or null to start at the newest bookmark. */
      at: Schema.NullOr(Schema.String),
      /** Whether an earlier pass reached the oldest bookmark. */
      complete: Schema.Boolean,
    }),
  ),
  OptionalText = Schema.optional(Schema.NullOr(Schema.String)),
  PostSchema = Schema.Struct({
    tweet_id: Schema.String,
    created_at: OptionalText,
    full_text: Schema.String,
    author: Schema.Struct({ screen_name: Schema.NullOr(Schema.String), name: Schema.NullOr(Schema.String) }),
    entities: Schema.Struct({
      urls: Schema.Array(Schema.Struct({ url: OptionalText, expanded_url: OptionalText, display_url: OptionalText })),
    }),
    media: Schema.Array(
      Schema.Struct({
        type: Schema.NullOr(Schema.String),
        url: Schema.NullOr(Schema.String),
        alt_text: Schema.NullOr(Schema.String),
        variants: Schema.optional(Schema.Array(Schema.Struct({ url: Schema.NullOr(Schema.String) }))),
      }),
    ),
    card: Schema.optional(
      Schema.NullOr(Schema.Struct({ url: OptionalText, title: OptionalText, description: OptionalText })),
    ),
    quoted_tweet: Schema.optional(Schema.Unknown),
  });

type Post = Schema.Schema.Type<typeof PostSchema>;
type Cursor = Schema.Schema.Type<typeof CursorSchema>;

export interface XBookmarksDependencies extends ImageDependencies {
  readonly session: XSessionProvider;
  readonly readCredentials: (userId: string) => Promise<Credentials>;
  readonly now: () => number;
  readonly pageGapMs: number;
}

export function createXBookmarksSource(dependencies: XBookmarksDependencies): ScheduledSource {
  return {
    name: NAME,
    everyMinutes: EVERY_MINUTES,
    pull: Effect.fnUntraced(function* (client, stored) {
      const { account, credentials } = yield* readAccount(dependencies),
        cursor = yield* readCursor(stored, account),
        page = yield* readPage(dependencies, account, credentials, cursor.at).pipe(
          Effect.map((read) => ({ ...read, complete: cursor.complete })),
          Effect.catch((failure) =>
            cursor.at !== null && failure.kind === "query" && failure.transient
              ? readPage(dependencies, account, credentials, null).pipe(
                Effect.map((read) => ({ ...read, complete: false })),
              )
              : Effect.fail(failure)),
          Effect.mapError(pullError),
        ),
        posts = page.bookmarks.filter(({ status }) => status === "available"),
        known = posts.length > 0
          ? yield* client.knownItems(NAME, posts.map(({ tweet_id }) => tweet_id))
          : new Set<string>(),
        fresh = posts.filter(({ tweet_id }) => !known.has(tweet_id)),
        done = page.next === null || (page.complete && posts.length > 0 && fresh.length === 0);
      return {
        items: fresh.map((post) => readPost(post).pipe(
          Effect.flatMap((decoded) => {
            const item = bookmarkItem(decoded, dependencies.now());
            return copyPageImages(client, item.markdown, item.url, dependencies).pipe(
              Effect.map((markdown) => ({ ...item, markdown })),
            );
          }),
        )),
        cursor: Schema.encodeSync(CursorSchema)(
          done ? { account, at: null, complete: true } : { account, at: page.next, complete: page.complete },
        ),
        done,
      };
    }),
  };
}

const readAccount = Effect.fnUntraced(function* ({ session, readCredentials }: XBookmarksDependencies) {
  const { userId } = yield* fromChrome(session);
  if (!userId) {
    return yield* Effect.fail(
      new PullError({ message: "This browser is signed out of X.", action: "Sign in to X in this browser.", retryInMinutes: RETRY_MINUTES }),
    );
  }
  const credentials = yield* fromChrome(() => readCredentials(userId));
  if (!credentials.authorization || !credentials.queryIds["Bookmarks"]) {
    return yield* Effect.fail(
      new PullError({ message: "X's bookmarks page was never opened in this browser.", action: OPEN_BOOKMARKS, retryInMinutes: RETRY_MINUTES }),
    );
  }
  return { account: userId, credentials };
});

function fromChrome<T>(read: () => Promise<T>) {
  return Effect.tryPromise({
    try: read,
    catch: () => new PullError({ message: "The browser did not answer.", action: WAIT, retryInMinutes: RETRY_MINUTES }),
  });
}

function readCursor(stored: string | null, account: string): Effect.Effect<Cursor, PullError> {
  if (stored === null) return Effect.succeed({ account, at: null, complete: false });
  return Schema.decodeUnknownEffect(CursorSchema)(stored).pipe(
    Effect.mapError(() => new PullError({
      message: "The saved position cannot be read.",
      action: "Turn X bookmarks off and on again.",
      retryInMinutes: EVERY_MINUTES,
    })),
    Effect.filterOrFail(
      (cursor) => cursor.account === account,
      () => new PullError({
        message: "This browser is signed in to a different X account.",
        action: "Sign in with the first account, or turn X bookmarks off and on to import from this one.",
        retryInMinutes: RETRY_MINUTES,
      }),
    ),
  );
}

/** Skips empty pages, which X serves between full ones. `next` is null at the oldest bookmark. */
const readPage = Effect.fnUntraced(function* (
  { session, pageGapMs, now }: XBookmarksDependencies,
  account: string,
  credentials: Credentials,
  start: string | null,
) {
  let at = start;
  for (let empty = 1; ; empty++) {
    if (at !== null) yield* Effect.sleep(pageGapMs);
    const variables = at === null ? { count: PAGE_SIZE } : { count: PAGE_SIZE, cursor: at },
      data = yield* graphqlRequest(account, credentials, "Bookmarks", variables, null, session),
      page = parseTimeline(data, new Date(now()).toISOString());
    if (!page.valid) return yield* Effect.fail(new RequestFailure("response", page.detail ?? "unknown format"));
    const next = page.terminated || page.nextCursor === at ? null : page.nextCursor;
    if (page.bookmarks.length > 0) return { bookmarks: page.bookmarks, next };
    if (next === null) return { bookmarks: [], next };
    if (empty === MAX_EMPTY_PAGES) return yield* Effect.fail(new RequestFailure("network", `X returned ${MAX_EMPTY_PAGES} empty pages in a row.`));
    at = next;
  }
});

function pullError(failure: RequestFailure): PullError {
  const { kind, message, retryAfterMs = 0 } = failure,
    fail = (action: string, retryInMinutes = RETRY_MINUTES) => new PullError({ message, action, retryInMinutes });
  switch (kind) {
    case "auth":
      return fail(`Sign in to X in this browser. ${OPEN_BOOKMARKS}`);
    case "query":
      return fail(OPEN_BOOKMARKS);
    case "rate_limit":
      return fail(WAIT, Math.max(RETRY_MINUTES, Math.ceil(retryAfterMs / 60_000)));
    case "response":
      return new PullError({
        message: `X answered in a new format: ${message}`,
        action: "Update this extension.",
        retryInMinutes: EVERY_MINUTES,
      });
    default:
      return fail(WAIT);
  }
}

function readPost(bookmark: Bookmark): Effect.Effect<Post, PullError> {
  return Schema.decodeUnknownEffect(PostSchema)(bookmark).pipe(
    Effect.mapError(() => new PullError({
      message: `X sent post ${bookmark.tweet_id} in a new format.`,
      action: "Update this extension.",
      retryInMinutes: EVERY_MINUTES,
    })),
  );
}

export function bookmarkItem(post: Post, capturedAtMs: number): IngestItem & { readonly url: string } {
  const url = postUrl(post),
    name = authorName(post),
    words = decodeEntities(post.full_text).replaceAll(/https:\/\/t\.co\/\w+/gu, " ").trim(),
    title = shortTitle(words ? `${name}: ${words}` : `${name} on X`),
    quoted = quotedBlock(post.quoted_tweet),
    blocks = [`# ${escapeText(title)}`, facts("Post on X", post), ...postBlocks(post), ...(quoted ? [quoted] : [])];
  return { source: NAME, externalId: post.tweet_id, title, url, capturedAtMs, markdown: `${blocks.join("\n\n")}\n` };
}

function postBlocks(post: Post): string[] {
  return [postText(post), cardBlock(post), ...post.media.map(mediaBlock)].filter((block) => block !== "");
}

function facts(label: string, post: Post): string {
  const handle = post.author.screen_name ? ` (@${escapeText(post.author.screen_name)})` : "",
    postedAt = Date.parse(post.created_at ?? "");
  return [
    markdownLink(label, postUrl(post)),
    escapeText(authorName(post)) + handle,
    ...(Number.isNaN(postedAt) ? [] : [new Date(postedAt).toISOString().slice(0, 10)]),
  ].join(" · ");
}

function authorName({ author }: Post): string {
  return author.name?.trim() || author.screen_name || "Unknown author";
}

function postUrl({ author, tweet_id }: Post): string {
  return `https://x.com/${author.screen_name ?? "i/web"}/status/${tweet_id}`;
}

/** X shortens every link in the text and adds one for the pictures, which has no entry in `entities`. */
function postText(post: Post): string {
  const links = new Map(post.entities.urls.map((link) => [link.url, link])),
    parts = decodeEntities(post.full_text).split(/(https:\/\/t\.co\/\w+)/u),
    placeholders: string[] = [],
    text = parts.map((part, index) => {
      if (index % 2 === 0) return part;
      const link = links.get(part);
      if (!link?.expanded_url) return post.media.length > 0 ? "" : part;
      placeholders.push(markdownLink(link.display_url || link.expanded_url, link.expanded_url));
      return LINK_PLACE;
    }).join("");
  return escapeLines(text).replaceAll(/(!)?\u{F0000}/gu, (_match, bang: string | undefined) =>
    `${bang ? "\\!" : ""}${placeholders.shift() ?? ""}`);
}

const LINK_PLACE = "\u{F0000}";

function cardBlock({ card, entities }: Post): string {
  if (!card?.title || !card.url) return "";
  const url = entities.urls.find((link) => link.url === card.url)?.expanded_url ?? card.url,
    heading = markdownLink(card.title, url);
  return card.description ? `${heading}\n${escapeText(card.description)}` : heading;
}

function mediaBlock({ type, url, alt_text, variants }: Post["media"][number]): string {
  if (!url || !isWebAddress(url)) return "";
  const picture = `![${escapeText(alt_text ?? "")}](<${new URL(url).href}>)`,
    video = variants?.find((variant) => variant.url)?.url;
  return type === "photo" || !video ? picture : `${picture}\n\n${markdownLink("Watch the video", video)}`;
}

function quotedBlock(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  const lines = Schema.is(PostSchema)(value)
    ? [facts("Quoted post", value), ...postBlocks(value)].join("\n\n")
    : "The quoted post is unavailable.";
  return lines.split("\n").map((line) => line ? `> ${line}` : ">").join("\n");
}

function decodeEntities(text: string): string {
  return text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
}
