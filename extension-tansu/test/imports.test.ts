import { Effect } from "effect";
import { expect, test, vi } from "vitest";
import { createTansuClient, type IngestItem } from "../src/client.ts";
import { type ImportSource, runPendingImports, SourceError } from "../src/imports.ts";
import { parseConnection, permissionPattern, readTansuConnection } from "../src/settings.ts";

const connection = { origin: "https://notes.example.com", token: "tansu_v_c_secret" },
  item: IngestItem = { source: "youtube", externalId: "a", title: "A", url: null, capturedAtMs: 1, markdown: "# A\n" },
  source: ImportSource = {
    hosts: ["www.youtube.com"],
    read: (url) =>
      url.pathname === "/gone"
        ? Effect.fail(new SourceError({ message: "No captions.", retryable: false }))
        : Effect.succeed(item),
  };

interface Call {
  readonly path: string;
  readonly body: unknown;
  readonly init: RequestInit;
}

function server(urls: string[], completeStatus = 200) {
  const calls: Call[] = [];
  let next = 0;
  const client = createTansuClient(connection, async (input, init = {}) => {
    const path = String(input).replace("https://notes.example.com/api/v2/client", ""),
      body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ path, body, init });
    if (path === "/imports/claim") {
      const url = urls[next++];
      return Response.json({
        claim: url ? { importId: `i${next}`, url, leaseId: `l${next}`, leaseExpiresAtMs: 9 } : null,
      });
    }
    if (path.endsWith("/complete")) {
      return Response.json({ kind: "created", noteId: "n", path: "imports/A.md" }, { status: completeStatus });
    }
    return Response.json({});
  });
  return { calls, client };
}

test("completes readable imports, reports unreadable ones and stops when none are left", async () => {
  const { calls, client } = server(["https://www.youtube.com/gone", "https://www.youtube.com/watch"]);
  await Effect.runPromise(runPendingImports(client, [source]));
  expect(calls.map(({ path, body }) => ({ path, body }))).toEqual([
    { path: "/imports/claim", body: { hosts: ["www.youtube.com"] } },
    { path: "/imports/i1/fail", body: { leaseId: "l1", error: "No captions.", retryable: false } },
    { path: "/imports/claim", body: { hosts: ["www.youtube.com"] } },
    { path: "/imports/i2/complete", body: { leaseId: "l2", item } },
    { path: "/imports/claim", body: { hosts: ["www.youtube.com"] } },
  ]);
  for (const { init } of calls) {
    expect(init).toMatchObject({ credentials: "omit", redirect: "error" });
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer tansu_v_c_secret");
  }
});

test("a saved link that is not an address is reported instead of stopping the run", async () => {
  const { calls, client } = server(["not an address", "https://www.youtube.com/watch"]);
  await Effect.runPromise(runPendingImports(client, [source]));
  expect(calls.map(({ path }) => path)).toEqual([
    "/imports/claim", "/imports/i1/fail", "/imports/claim", "/imports/i2/complete", "/imports/claim",
  ]);
  expect(calls[1]?.body).toMatchObject({ retryable: false });
});

test("a stored server address is checked again before the token can be sent to it", async () => {
  const stored = { origin: "https://notes.example.com", token: "tansu_a" },
    get = vi.fn(async () => ({ "tansu/connection": stored }));
  vi.stubGlobal("chrome", { storage: { local: { get } } });
  try {
    expect(await readTansuConnection()).toEqual(stored);
    for (const origin of ["http://notes.example.com", "https://notes.example.com/path", "notes"]) {
      get.mockResolvedValueOnce({ "tansu/connection": { ...stored, origin } });
      await expect(readTansuConnection()).rejects.toThrow();
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

test("a lease lost to another browser does not stop the run, and a server failure does", async () => {
  const lost = server(["https://www.youtube.com/a", "https://www.youtube.com/b"], 409);
  await Effect.runPromise(runPendingImports(lost.client, [source]));
  expect(lost.calls.filter(({ path }) => path.endsWith("/complete"))).toHaveLength(2);

  const broken = server(["https://www.youtube.com/a", "https://www.youtube.com/b"], 500);
  const error = await Effect.runPromise(Effect.flip(runPendingImports(broken.client, [source])));
  expect(error).toMatchObject({ _tag: "TansuError", status: 500 });
  expect(broken.calls).toHaveLength(2);
});

test("accepts only a bare HTTPS or loopback server address and a whole token", () => {
  expect(parseConnection(" https://notes.example.com/ ", " tansu_v_c_s ")).toEqual({
    origin: "https://notes.example.com",
    token: "tansu_v_c_s",
  });
  expect(permissionPattern(parseConnection("https://notes.example.com:8443", "tansu_a"))).toBe("https://notes.example.com/*");
  expect(permissionPattern(parseConnection("http://127.0.0.1:3000", "tansu_a"))).toBeUndefined();
  for (const server of ["http://notes.example.com", "https://u:p@notes.example.com", "https://notes.example.com/x", "notes"]) {
    expect(() => parseConnection(server, "tansu_a")).toThrow();
  }
  for (const token of ["", "tansu_a b", "other"]) {
    expect(() => parseConnection("https://notes.example.com", token)).toThrow(/token/u);
  }
});
