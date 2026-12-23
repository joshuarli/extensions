import { Effect } from "effect";
import { expect, test } from "vitest";
import { createChatgptSource } from "../src/chatgpt-source.ts";
import { runDueSources } from "../src/sources.ts";
import { fakeTansu, type FakeTansu } from "./fake-tansu.ts";

interface Chat {
  readonly id: string;
  readonly updated: number;
  readonly record?: object | null;
}

const text = (role: string, parts: unknown[], more: object = {}) => ({
    author: { role }, recipient: "all", content: { content_type: "text", parts }, metadata: {}, ...more,
  }),
  /** A record whose messages follow each other. */
  record = (...messages: object[]) => ({
    current_node: `n${messages.length - 1}`,
    mapping: Object.fromEntries(messages.map((message, index) => [`n${index}`, { parent: index ? `n${index - 1}` : null, message }])),
  }),
  hello = record(text("user", ["Hello"]), text("assistant", ["Hi"]));

/** Lists 50 chats a page, newest first, as ChatGPT does. */
function serveChatgpt(active: readonly Chat[], archived: readonly Chat[] = [], account: string | null = "u1") {
  const read: string[] = [],
    fetch = async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = new URL(String(input)),
        id = url.pathname.split("/backend-api/conversation/")[1];
      if (url.pathname === "/api/auth/session") {
        expect(init.credentials).toBe("include");
        return Response.json(account ? { user: { id: account }, accessToken: "secret" } : {});
      }
      expect(init).toMatchObject({ credentials: "omit", headers: { Authorization: "Bearer secret" } });
      if (id) {
        const chat = [...active, ...archived].find((item) => encodeURIComponent(item.id) === id);
        read.push(id);
        return chat?.record === null ? new Response(null, { status: 404 }) : Response.json(chat?.record ?? hello);
      }
      const isArchived = url.searchParams.has("is_archived"),
        chats = isArchived ? archived : active,
        offset = Number(url.searchParams.get("offset"));
      return Response.json({
        total: chats.length,
        items: chats.slice(offset, offset + 50).map((chat) => ({
          id: chat.id, title: `Chat ${chat.id}`, create_time: 86_400, update_time: chat.updated, is_archived: isArchived,
        })),
      });
    };
  return { read, fetch };
}

async function run(tansu: FakeTansu, fetch: typeof globalThis.fetch): Promise<void> {
  await Effect.runPromise(runDueSources(tansu.client, [createChatgptSource({ fetch, now: () => 5, requestGapMs: 0 })]));
}

test("imports every active and archived chat, then only the ones that changed", async () => {
  const many = Array.from({ length: 60 }, (_, index) => ({ id: `c${index}`, updated: 1000 - index })),
    first = serveChatgpt(many, [{ id: "old", updated: 10 }, { id: "gone", updated: 9, record: null }]),
    tansu = fakeTansu("chatgpt");
  await run(tansu, first.fetch);
  expect(first.read).toHaveLength(62);
  expect(tansu.items.size).toBe(61);
  expect(tansu.items.has("gone")).toBe(false);

  const second = serveChatgpt([{ id: "c7", updated: 2000 }, ...many], [{ id: "old", updated: 10 }]);
  await run(fakeTansu("chatgpt", tansu.cursor()), second.fetch);
  expect(second.read).toEqual(["c7"]);
});

test("a chat becomes a note with the shown messages only", async () => {
  const chat = {
      id: "a b",
      updated: 10,
      record: record(
        text("system", ["Hidden"]),
        text("user", ["Which **salmon**?", { content_type: "image_asset_pointer" }]),
        text("assistant", ["search()"], { recipient: "web" }),
        text("assistant", ["Thinking"], { channel: "analysis" }),
        text("tool", ["Result"]),
        text("assistant", ["Hidden too"], { metadata: { is_visually_hidden_from_conversation: true } }),
        text("assistant", ["Sockeye\u{E200}cite\u{E202}turn0\u{E201}.\u{E200}cite\u{E202}turn1\u{E201}"], {
          metadata: { content_references: [{ matched_text: "\u{E200}cite\u{E202}turn0\u{E201}", alt: " ([Fish](https://fish.example))" }] },
        }),
        text("assistant", ["- Keta"]),
      ),
    },
    tansu = fakeTansu("chatgpt");
  await run(tansu, serveChatgpt([chat]).fetch);
  expect(tansu.items.get("a b")).toEqual({
    source: "chatgpt",
    externalId: "a b",
    title: "Chat a b",
    url: "https://chatgpt.com/c/a%20b",
    capturedAtMs: 5,
    markdown: [
      "# Chat a b",
      "[Open in ChatGPT](<https://chatgpt.com/c/a%20b>) · 1970-01-02",
      "## You",
      "Which **salmon**?\n\n*A file or picture is in the original conversation.*",
      "## ChatGPT",
      "Sockeye ([Fish](https://fish.example)).",
      "- Keta\n",
    ].join("\n\n"),
  });
});

test("a replaced answer is left out", async () => {
  const branched = {
      current_node: "new",
      mapping: {
        ask: { parent: null, message: text("user", ["Question"]) },
        old: { parent: "ask", message: text("assistant", ["First answer"]) },
        new: { parent: "ask", message: text("assistant", ["Second answer"]) },
      },
    },
    tansu = fakeTansu("chatgpt");
  await run(tansu, serveChatgpt([{ id: "a", updated: 10, record: branched }]).fetch);
  expect(tansu.items.get("a")?.markdown).toContain("Second answer");
  expect(tansu.items.get("a")?.markdown).not.toContain("First answer");
});

test("each failure names one thing to do", async () => {
  const action = async (fetch: typeof globalThis.fetch, start: string | null = null) => {
    const tansu = fakeTansu("chatgpt", start);
    await run(tansu, fetch);
    return tansu.calls.find(({ path }) => path.endsWith("/fail"))?.body;
  };
  expect(await action(serveChatgpt([], [], null).fetch)).toMatchObject({ action: expect.stringContaining("sign in") });
  expect(await action(async () => new Response(null, { status: 403 }))).toMatchObject({ action: expect.stringContaining("sign in") });
  expect(await action(async () => new Response(null, { status: 429 }))).toMatchObject({ retryInMinutes: 30 });
  expect(await action(async () => { throw new TypeError("offline"); })).toMatchObject({ error: "ChatGPT cannot be reached." });

  const tansu = fakeTansu("chatgpt");
  await run(tansu, serveChatgpt([]).fetch);
  expect(await action(serveChatgpt([], [], "u2").fetch, tansu.cursor())).toMatchObject({
    error: expect.stringContaining("different ChatGPT account"),
  });
});
