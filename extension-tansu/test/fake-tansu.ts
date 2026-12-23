import { createTansuClient, type IngestItem } from "../src/client.ts";

interface Answers {
  /** Answers by path, for the paths that need something other than success. */
  readonly [path: string]: (body: Record<string, unknown>) => Response | undefined;
}

export interface FakeTansu {
  readonly client: ReturnType<typeof createTansuClient>;
  readonly calls: { readonly path: string; readonly body: Record<string, unknown> }[];
  readonly items: Map<string, IngestItem>;
  readonly cursor: () => string | null;
  readonly paths: () => string[];
}

/** A server with one source that is due once, and a vault that accepts every item. */
export function fakeTansu(name: string, start: string | null = null, answers: Answers = {}): FakeTansu {
  const calls: { path: string; body: Record<string, unknown> }[] = [],
    items = new Map<string, IngestItem>();
  let cursor = start,
    due = true;
  const client = createTansuClient({ origin: "https://notes.example.com", token: "tansu_v_c_s" }, async (input, init = {}) => {
    const path = String(input).replace("https://notes.example.com/api/v2/client", ""),
      body = typeof init.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : {};
    calls.push({ path, body });
    const answer = answers[path]?.(body);
    if (answer) return answer;
    if (path === "/sources/claim") {
      const claim = due ? { name, cursor, leaseId: "lease", leaseExpiresAtMs: 9 } : null;
      due = false;
      return Response.json({ claim });
    }
    if (path === "/items/known") {
      return Response.json({ externalIds: (body["externalIds"] as string[]).filter((id) => items.has(id)) });
    }
    if (path === "/items") {
      for (const item of body["items"] as IngestItem[]) items.set(item.externalId, item);
      return Response.json({ results: [{ kind: "created", noteId: "n", path: "imports/A.md" }] });
    }
    if (path === "/images") return Response.json({ markdown: "![[z-images/copied.webp]]" });
    if (typeof body["cursor"] === "string") ({ cursor } = body as { cursor: string });
    return Response.json({});
  });
  return { client, calls, items, cursor: () => cursor, paths: () => calls.map(({ path }) => path) };
}
