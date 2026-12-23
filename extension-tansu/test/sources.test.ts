import { Effect } from "effect";
import { expect, test } from "vitest";
import type { IngestItem } from "../src/client.ts";
import { PullError, runDueSources, type ScheduledSource } from "../src/sources.ts";
import { fakeTansu } from "./fake-tansu.ts";

const item = (externalId: string): IngestItem => ({
    source: "feed", externalId, title: externalId, url: null, capturedAtMs: 1, markdown: "# A\n",
  }),
  /** Three pages with the ids a0 and b0, a1 and b1, a2 and b2. */
  feed: ScheduledSource = {
    name: "feed",
    everyMinutes: 60,
    pull: (_client, cursor) => {
      const page = Number(cursor ?? "0");
      return Effect.succeed({
        items: [Effect.succeed(item(`a${page}`)), Effect.succeed(null), Effect.succeed(item(`b${page}`))],
        cursor: String(page + 1),
        done: page === 2,
      });
    },
  };

test("saves every page before moving the cursor past it, then sets the next run", async () => {
  const tansu = fakeTansu("feed");
  await Effect.runPromise(runDueSources(tansu.client, [feed]));
  expect([...tansu.items.keys()]).toEqual(["a0", "b0", "a1", "b1", "a2", "b2"]);
  expect(tansu.paths()).toEqual([
    "/sources/claim",
    "/items", "/items", "/sources/feed/checkpoint",
    "/items", "/items", "/sources/feed/checkpoint",
    "/items", "/items", "/sources/feed/finish",
    "/sources/claim",
  ]);
  expect(tansu.calls.at(-2)?.body).toEqual({ leaseId: "lease", cursor: "3", nextInMinutes: 60 });
});

test("continues from the cursor another browser left", async () => {
  const tansu = fakeTansu("feed", "2");
  await Effect.runPromise(runDueSources(tansu.client, [feed]));
  expect([...tansu.items.keys()]).toEqual(["a2", "b2"]);
});

test("a failed read keeps the last cursor and reports what to do", async () => {
  const tansu = fakeTansu("feed"),
    failing: ScheduledSource = {
      ...feed,
      pull: (client, cursor) =>
        cursor === "1"
          ? Effect.fail(new PullError({ message: "Signed out.", action: "Sign in.", retryInMinutes: 5 }))
          : feed.pull(client, cursor),
    };
  await Effect.runPromise(runDueSources(tansu.client, [failing]));
  expect(tansu.cursor()).toBe("1");
  expect(tansu.calls.at(-2)).toEqual({
    path: "/sources/feed/fail",
    body: { leaseId: "lease", error: "Signed out.", action: "Sign in.", retryInMinutes: 5 },
  });
});

test("a refused item does not stop the others and is reported at the end", async () => {
  const refused = (body: Record<string, unknown>) =>
      JSON.stringify(body).includes('"a1"')
        ? Response.json({ results: [{ kind: "rejected", message: "too long" }] })
        : undefined,
    tansu = fakeTansu("feed", null, { "/items": refused });
  await Effect.runPromise(runDueSources(tansu.client, [feed]));
  expect([...tansu.items.keys()]).toEqual(["a0", "b0", "b1", "a2", "b2"]);
  expect(tansu.cursor()).toBe("3");
  expect(tansu.calls.at(-2)).toMatchObject({
    path: "/sources/feed/fail",
    body: { error: "Tansu refused 1 of the items. a1: too long", retryInMinutes: 60 },
  });
});

test("a lost lease ends the source quietly, and a server failure ends the run", async () => {
  const lost = fakeTansu("feed", null, { "/sources/feed/checkpoint": () => new Response(null, { status: 409 }) });
  await Effect.runPromise(runDueSources(lost.client, [feed]));
  expect([...lost.items.keys()]).toEqual(["a0", "b0"]);
  expect(lost.paths().at(-1)).toBe("/sources/claim");

  const broken = fakeTansu("feed", null, { "/items": () => new Response(null, { status: 500 }) }),
    error = await Effect.runPromise(Effect.flip(runDueSources(broken.client, [feed])));
  expect(error).toMatchObject({ _tag: "TansuError", status: 500 });
  expect(broken.paths()).toEqual(["/sources/claim", "/items"]);
});
