import { Effect, Schema } from "effect";
import { parseConversationsPage, parseSession } from "../../chatgpt-archive-core/src/schema.ts";
import type { ChatRef } from "../../chatgpt-archive-core/src/types.ts";
import type { IngestItem } from "./client.ts";
import { escapeText, markdownLink, shortTitle } from "./markdown.ts";
import { PullError, type ScheduledSource } from "./sources.ts";

const NAME = "chatgpt",
  ORIGIN = "https://chatgpt.com",
  PAGE_SIZE = 50,
  EVERY_MINUTES = 60,
  RETRY_MINUTES = 5,
  RATE_LIMIT_MINUTES = 30,
  REQUEST_TIMEOUT_MS = 60_000,
  WAIT = "Nothing. The next attempt starts by itself.",
  SIGN_IN = "Open https://chatgpt.com in this browser and sign in.",
  ScopeSchema = Schema.Literals(["active", "archived"]),
  WatermarkSchema = Schema.Struct({ active: Schema.Number, archived: Schema.Number }),
  CursorSchema = Schema.fromJsonString(
    Schema.Struct({
      account: Schema.String,
      /** Chats updated up to this time are imported. */
      importedUntilMs: WatermarkSchema,
      scope: ScopeSchema,
      offset: Schema.Number,
      /** The newest update seen in this pass over the scope. */
      newestMs: Schema.Number,
    }),
  ),
  ReferenceSchema = Schema.Struct({ matched_text: Schema.String, alt: Schema.String }),
  TranscriptSchema = Schema.Struct({ content_type: Schema.Literal("audio_transcription"), text: Schema.String }),
  MessageSchema = Schema.Struct({
    author: Schema.Struct({ role: Schema.String }),
    recipient: Schema.optional(Schema.NullOr(Schema.String)),
    channel: Schema.optional(Schema.NullOr(Schema.String)),
    content: Schema.Struct({
      content_type: Schema.String,
      parts: Schema.optional(Schema.Array(Schema.Unknown)),
    }),
    metadata: Schema.optional(Schema.NullOr(Schema.Struct({
      is_visually_hidden_from_conversation: Schema.optional(Schema.NullOr(Schema.Boolean)),
      content_references: Schema.optional(Schema.NullOr(Schema.Array(Schema.Unknown))),
    }))),
  }),
  RecordSchema = Schema.Struct({
    current_node: Schema.String,
    mapping: Schema.Record(
      Schema.String,
      Schema.Struct({
        parent: Schema.optional(Schema.NullOr(Schema.String)),
        message: Schema.optional(Schema.NullOr(Schema.Unknown)),
      }),
    ),
  });

type Cursor = Schema.Schema.Type<typeof CursorSchema>;
type Message = Schema.Schema.Type<typeof MessageSchema>;
type Record = Schema.Schema.Type<typeof RecordSchema>;

export interface ChatgptDependencies {
  readonly fetch: typeof globalThis.fetch;
  readonly now: () => number;
  readonly requestGapMs: number;
}

export function createChatgptSource(dependencies: ChatgptDependencies): ScheduledSource {
  return {
    name: NAME,
    everyMinutes: EVERY_MINUTES,
    pull: Effect.fnUntraced(function* (_client, stored) {
      const { accountId, accessToken } = yield* readJson(dependencies, "/api/auth/session").pipe(
          Effect.flatMap((value) => Effect.try({
            try: () => parseSession(value),
            catch: () => new PullError({ message: "This browser is signed out of ChatGPT.", action: SIGN_IN, retryInMinutes: RETRY_MINUTES }),
          })),
        ),
        cursor = yield* readCursor(stored, accountId),
        { scope, offset } = cursor,
        importedUntil = cursor.importedUntilMs[scope],
        path = `/backend-api/conversations?offset=${offset}&limit=${PAGE_SIZE}&order=updated${scope === "archived" ? "&is_archived=true" : ""}`,
        value = yield* readJson(dependencies, path, accessToken),
        { items: chats, total } = yield* Effect.try({ try: () => parseConversationsPage(value, offset), catch: newFormat }),
        newestMs = Math.max(cursor.newestMs, ...chats.map(({ updatedMs }) => updatedMs)),
        last = chats.at(-1),
        scopeDone = !last || last.updatedMs <= importedUntil || offset + chats.length >= total,
        done = scopeDone && scope === "archived",
        next: Cursor = scopeDone
          ? {
            account: accountId,
            importedUntilMs: { ...cursor.importedUntilMs, [scope]: Math.max(importedUntil, newestMs) },
            scope: done ? "active" : "archived",
            offset: 0,
            newestMs: 0,
          }
          : { ...cursor, offset: offset + chats.length, newestMs };
      return {
        items: chats.filter(({ updatedMs }) => updatedMs > importedUntil)
          .map((chat) => readChat(dependencies, accessToken, chat)),
        cursor: Schema.encodeSync(CursorSchema)(next),
        done,
      };
    }),
  };
}

function readCursor(stored: string | null, account: string): Effect.Effect<Cursor, PullError> {
  if (stored === null) {
    return Effect.succeed({ account, importedUntilMs: { active: 0, archived: 0 }, scope: "active", offset: 0, newestMs: 0 });
  }
  return Schema.decodeUnknownEffect(CursorSchema)(stored).pipe(
    Effect.mapError(() => new PullError({
      message: "The saved position cannot be read.",
      action: "Turn ChatGPT off and on again.",
      retryInMinutes: EVERY_MINUTES,
    })),
    Effect.filterOrFail(
      (cursor) => cursor.account === account,
      () => new PullError({
        message: "This browser is signed in to a different ChatGPT account.",
        action: "Sign in with the first account, or turn ChatGPT off and on to import from this one.",
        retryInMinutes: RETRY_MINUTES,
      }),
    ),
  );
}

const readChat = Effect.fnUntraced(function* (dependencies: ChatgptDependencies, accessToken: string, chat: ChatRef) {
  yield* Effect.sleep(dependencies.requestGapMs);
  const value = yield* readJson(dependencies, `/backend-api/conversation/${encodeURIComponent(chat.id)}`, accessToken);
  if (value === null) return null;
  const record = yield* Schema.decodeUnknownEffect(RecordSchema)(value).pipe(Effect.mapError(newFormat));
  return chatItem(chat, record, dependencies.now());
});

/** Gives null when the address does not exist. */
function readJson(
  { fetch }: ChatgptDependencies,
  path: string,
  accessToken?: string,
): Effect.Effect<unknown, PullError> {
  return Effect.tryPromise({
    try: async (signal) => {
      const response = await fetch(ORIGIN + path, {
        ...(accessToken ? { headers: { Authorization: `Bearer ${accessToken}` } } : {}),
        credentials: accessToken ? "omit" : "include",
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
      });
      if (response.status === 404) return null;
      if (!response.ok) throw statusError(response.status);
      const value: unknown = await response.json();
      return value;
    },
    catch: (cause) => cause instanceof PullError
      ? cause
      : new PullError({ message: "ChatGPT cannot be reached.", action: WAIT, retryInMinutes: RETRY_MINUTES }),
  });
}

function statusError(status: number): PullError {
  const message = `ChatGPT answered with HTTP ${status}.`;
  switch (status) {
    case 401:
    case 403:
      return new PullError({ message, action: SIGN_IN, retryInMinutes: RETRY_MINUTES });
    case 429:
      return new PullError({ message: "ChatGPT asked for fewer requests.", action: WAIT, retryInMinutes: RATE_LIMIT_MINUTES });
    default:
      return new PullError({ message, action: WAIT, retryInMinutes: RETRY_MINUTES });
  }
}

function newFormat(): PullError {
  return new PullError({
    message: "ChatGPT answered in a new format.",
    action: "Update this extension.",
    retryInMinutes: EVERY_MINUTES,
  });
}

export function chatItem(chat: ChatRef, record: Record, capturedAtMs: number): IngestItem | null {
  const url = `${ORIGIN}/c/${encodeURIComponent(chat.id)}`,
    title = shortTitle(chat.title) || "ChatGPT conversation",
    blocks: string[] = [];
  let speaker = "";
  for (const message of visibleMessages(record)) {
    const text = messageText(message);
    if (!text) continue;
    if (message.author.role !== speaker) {
      speaker = message.author.role;
      blocks.push(speaker === "user" ? "## You" : "## ChatGPT");
    }
    blocks.push(text);
  }
  if (blocks.length === 0) return null;
  const facts = [
    markdownLink("Open in ChatGPT", url),
    ...(chat.createdMs > 0 ? [new Date(chat.createdMs).toISOString().slice(0, 10)] : []),
  ];
  return {
    source: NAME,
    externalId: chat.id,
    title,
    url,
    capturedAtMs,
    markdown: `${[`# ${escapeText(title)}`, facts.join(" · "), ...blocks].join("\n\n")}\n`,
  };
}

/** Follows the branch that ChatGPT shows, which leaves out answers that were replaced. */
function visibleMessages({ mapping, current_node }: Record): Message[] {
  const messages: Message[] = [],
    seen = new Set<string>();
  for (let id: string | null | undefined = current_node; id && !seen.has(id); id = mapping[id]?.parent) {
    seen.add(id);
    const message = mapping[id]?.message;
    if (Schema.is(MessageSchema)(message) && isShown(message)) messages.push(message);
  }
  return messages.toReversed();
}

function isShown({ author, recipient, channel, content, metadata }: Message): boolean {
  return (author.role === "user" || author.role === "assistant") &&
    (recipient ?? "all") === "all" &&
    channel !== "analysis" &&
    (content.content_type === "text" || content.content_type === "multimodal_text") &&
    metadata?.is_visually_hidden_from_conversation !== true;
}

function messageText({ content, metadata }: Message): string {
  const parts = (content.parts ?? []).map((part) =>
    typeof part === "string"
      ? part.trim()
      : Schema.is(TranscriptSchema)(part)
      ? part.text.trim()
      : "*A file or picture is in the original conversation.*");
  let text = parts.filter((part) => part !== "").join("\n\n");
  for (const reference of metadata?.content_references ?? []) {
    if (Schema.is(ReferenceSchema)(reference) && reference.matched_text.trim()) {
      text = text.replaceAll(reference.matched_text, () => reference.alt);
    }
  }
  return text.replaceAll(/\u{E200}[^\u{E201}]*\u{E201}|【[^】]*†[^】]*】/gu, "").trim();
}
