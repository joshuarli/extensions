import { describe, expect, it } from "vitest";
import { Effect } from "effect";
import { saveTab, type SaveDependencies } from "../../onefile-core/src/workflow.ts";
import { readStoredArchive } from "../../onefile-core/src/zip.ts";
import { buildArchiveFilename } from "../../onefile-core/src/filename.ts";
import { ResourceFetchError } from "../../onefile-core/src/errors.ts";
import { fetchResourceBytes } from "../../onefile-core/src/fetch-resource.ts";

const capturedAtMs = new Date(2024, 4, 1, 10, 20, 30).getTime(),
  imageBytes = new Uint8Array([137, 80, 78, 71]),
  pageHtml = '<!DOCTYPE html><html><head><title>Hello</title></head><body><img src="onefile-resource-0"></body></html>';

function payload() {
  return {
    pageUrl: "https://example.com/page",
    title: "Hello",
    capturedAtMs,
    pageHtml,
    resources: [{ url: "https://example.com/a.png", kind: "image" as const }],
    unresolved: [],
  };
}

function stubDeps(overrides: Partial<SaveDependencies> = {}): SaveDependencies & {
  states: { tabId: number; title: string; badge: string }[];
  downloads: { blob: Blob; filename: string }[];
} {
  const states: { tabId: number; title: string; badge: string }[] = [],
    downloads: { blob: Blob; filename: string }[] = [];
  return {
    states,
    downloads,
    executeCapture: async () => payload(),
    fetchResource: async () => ({ data: imageBytes, mime: "image/png" }),
    downloadBlob: async (blob, filename) => {
      downloads.push({ blob, filename });
      return 7;
    },
    loadLoaderSource: async () => "/*loader*/",
    setActionState: async (tabId, title, badge) => {
      states.push({ tabId, title, badge });
    },
    log: () => undefined,
    nowMs: () => capturedAtMs,
    ...overrides,
  };
}

describe("saveTab", () => {
  it("saves a trivial page through download with the chartered filename", async () => {
    const deps = stubDeps(),
      outcome = await Effect.runPromise(saveTab({ id: 3, url: "https://example.com/page", title: "Hello" }, deps, new Map()));
    expect(outcome).toEqual({
      filename: buildArchiveFilename("Hello", new Date(capturedAtMs)),
      downloadId: 7,
      missingCount: 0,
      degraded: false,
    });
    expect(outcome.filename.endsWith(".u.zip.html")).toBe(true);
    expect(deps.downloads).toHaveLength(1);
    expect(deps.downloads[0]?.filename).toBe(outcome.filename);
    expect(deps.states[0]).toMatchObject({ tabId: 3, title: "Onefile is saving…" });
    expect(deps.states.at(-1)).toMatchObject({ tabId: 3, badge: "" });
  });

  it("writes a portable archive when the save asks for one", async () => {
    const deps = stubDeps({ archiveKind: "portable" }),
      outcome = await Effect.runPromise(saveTab({ id: 12, url: "https://example.com/page", title: "Hello" }, deps, new Map()));
    expect(outcome.filename.endsWith(".portable.html")).toBe(true);
    const download = deps.downloads[0];
    if (!download) throw new Error("expected one download");
    const text = new TextDecoder().decode(new Uint8Array(await download.blob.arrayBuffer()));
    expect(text).toContain('id="onefile-payload"');
    expect(text).toContain("resources/0.png");
  });

  it("fails loudly with an action state on restricted pages", async () => {
    const deps = stubDeps({
      executeCapture: async () => {
        throw new Error("Cannot access a chrome:// URL");
      },
    });
    const error = await Effect.runPromise(
      saveTab({ id: 4, url: "chrome://extensions/" }, deps, new Map()).pipe(Effect.flip),
    );
    expect(error).toMatchObject({ _tag: "CaptureFailedError", kind: "tab-not-accessible" });
    expect(deps.states.at(-1)).toMatchObject({ tabId: 4, title: "Onefile cannot save this page", badge: "!" });
    expect(deps.downloads).toHaveLength(0);
  });

  it("rejects an invalid capture payload", async () => {
    const deps = stubDeps({ executeCapture: async () => ({ bogus: true }) });
    const error = await Effect.runPromise(saveTab({ id: 5 }, deps, new Map()).pipe(Effect.flip));
    expect(error).toMatchObject({ _tag: "CaptureFailedError", kind: "invalid-payload" });
  });

  it("refuses overlapping saves on the same tab but allows other tabs", async () => {
    const deps = stubDeps(),
      inFlight = new Map([[6, "6-old"]]);
    const error = await Effect.runPromise(saveTab({ id: 6 }, deps, inFlight).pipe(Effect.flip));
    expect(error).toMatchObject({ _tag: "SaveInProgressError" });
    expect(deps.states.at(-1)).toMatchObject({ title: "Onefile is already saving this tab" });
    const outcome = await Effect.runPromise(saveTab({ id: 9 }, deps, inFlight));
    expect(outcome.degraded).toBe(false);
    expect(inFlight.has(9)).toBe(false);
  });

  it("degrades loudly when a resource fetch fails", async () => {
    const deps = stubDeps({
      fetchResource: async (url) => {
        throw new ResourceFetchError(url, "bad-status", "HTTP 404");
      },
    });
    const outcome = await Effect.runPromise(saveTab({ id: 8 }, deps, new Map()));
    expect(outcome.degraded).toBe(true);
    expect(outcome.missingCount).toBe(1);
    expect(deps.states.at(-1)).toMatchObject({ tabId: 8, badge: "!" });
  });

  it("archives public resources but does not request or include a remote page's private resource", async () => {
    const requests: string[] = [],
      deps = stubDeps({
        executeCapture: async () => ({
          ...payload(),
          pageHtml: '<img src="onefile-resource-0"><img src="onefile-resource-1">',
          resources: [
            { url: "http://127.0.0.1/image.png", kind: "image" as const },
            { url: "https://example.com/image.png", kind: "image" as const },
          ],
        }),
        fetchResource: (url, source) => fetchResourceBytes(url, async (input) => {
          expect(source).toBe(payload().pageUrl);
          requests.push(String(input));
          return new Response(imageBytes, { headers: { "content-type": "image/png" } });
        }, source),
      });
    const outcome = await Effect.runPromise(saveTab({ id: 23 }, deps, new Map()));
    expect(requests).toEqual(["https://example.com/image.png"]);
    expect(outcome).toMatchObject({ missingCount: 1, degraded: true });
    const archive = readStoredArchive(new Uint8Array(await deps.downloads[0]?.blob.arrayBuffer() ?? []));
    expect(archive.entries).toHaveLength(2); // metadata and public image only
  });

  it("clears the in-flight guard after a failure so the next click starts fresh", async () => {
    const inFlight = new Map<number, string>();
    let calls = 0;
    const flaky = stubDeps({
      executeCapture: async () => {
        calls += 1;
        if (calls === 1) throw new Error("suspension cut the worker");
        return payload();
      },
    });
    await expect(Effect.runPromise(saveTab({ id: 11 }, flaky, inFlight).pipe(Effect.flip))).resolves.toMatchObject({
      _tag: "CaptureFailedError",
    });
    expect(inFlight.has(11)).toBe(false);
    const outcome = await Effect.runPromise(saveTab({ id: 11 }, flaky, inFlight));
    expect(outcome.degraded).toBe(false);
    expect(calls).toBe(2);
  });

  it("archives the module import graph at origin paths", async () => {
    const modules = new Map<string, { data: Uint8Array; mime: string }>([
      ["https://example.com/startup.js", { data: new TextEncoder().encode("import('./dep.js').catch(() => {});"), mime: "application/javascript" }],
      ["https://example.com/dep.js", { data: new TextEncoder().encode("import './deep/leaf.js';"), mime: "application/javascript" }],
      ["https://example.com/deep/leaf.js", { data: new TextEncoder().encode("export const x = 1;"), mime: "application/javascript" }],
    ]);
    const deps = stubDeps({
      fetchResource: async (url, source) => {
        expect(source).toBe(payload().pageUrl);
        const hit = modules.get(url);
        if (!hit) throw new ResourceFetchError(url, "bad-status", "HTTP 404");
        return hit;
      },
      executeCapture: async () => ({
        ...payload(),
        pageHtml: '<script type="module" src="startup.js"></script>',
        resources: [{ url: "https://example.com/startup.js", kind: "script" as const }],
      }),
    });
    const outcome = await Effect.runPromise(saveTab({ id: 13 }, deps, new Map()));
    expect(outcome.degraded).toBe(false);
    const archiveBytes = new Uint8Array(await deps.downloads[0]?.blob.arrayBuffer() ?? []),
      directory = readStoredArchive(archiveBytes);
    expect(directory.entries.map((entry) => entry.name).sort()).toEqual(
      ["dep.js", "deep/leaf.js", "metadata.json", "startup.js"].sort(),
    );
  });

  it("walks minified module syntax through the graph", async () => {
    const modules = new Map<string, { data: Uint8Array; mime: string }>([
      [
        "https://example.com/startup.js",
        { data: new TextEncoder().encode('import{a}from"./min.js";import"./side.js";'), mime: "application/javascript" },
      ],
      ["https://example.com/min.js", { data: new TextEncoder().encode("export const a = 1;"), mime: "application/javascript" }],
      ["https://example.com/side.js", { data: new TextEncoder().encode("window.__side = true;"), mime: "application/javascript" }],
    ]);
    const deps = stubDeps({
      fetchResource: async (url, source) => {
        expect(source).toBe(payload().pageUrl);
        const hit = modules.get(url);
        if (!hit) throw new ResourceFetchError(url, "bad-status", "HTTP 404");
        return hit;
      },
      executeCapture: async () => ({
        ...payload(),
        pageHtml: '<script type="module" src="startup.js"></script>',
        resources: [{ url: "https://example.com/startup.js", kind: "script" as const }],
      }),
    });
    const outcome = await Effect.runPromise(saveTab({ id: 15 }, deps, new Map()));
    expect(outcome.degraded).toBe(false);
    const archiveBytes = new Uint8Array(await deps.downloads[0]?.blob.arrayBuffer() ?? []),
      directory = readStoredArchive(archiveBytes);
    expect(directory.entries.map((entry) => entry.name).sort()).toEqual(
      ["metadata.json", "min.js", "side.js", "startup.js"].sort(),
    );
  });

  it("leaves cross-origin modules in the graph as hotlinks", async () => {
    const deps = stubDeps({
      fetchResource: async (url) => {
        if (url === "https://example.com/startup.js") {
          return {
            data: new TextEncoder().encode('import "https://cdn.other.test/lib.js"; export const ok = 1;'),
            mime: "application/javascript",
          };
        }
        throw new ResourceFetchError(url, "bad-status", "HTTP 404");
      },
      executeCapture: async () => ({
        ...payload(),
        pageHtml: '<script type="module" src="startup.js"></script>',
        resources: [{ url: "https://example.com/startup.js", kind: "script" as const }],
      }),
    });
    const outcome = await Effect.runPromise(saveTab({ id: 16 }, deps, new Map()));
    expect(outcome.degraded).toBe(false);
    const archiveBytes = new Uint8Array(await deps.downloads[0]?.blob.arrayBuffer() ?? []),
      directory = readStoredArchive(archiveBytes);
    expect(directory.entries.map((entry) => entry.name).sort()).toEqual(
      ["metadata.json", "startup.js"].sort(),
    );
  });

  it("keeps entry names stable when resources resolve out of order", async () => {
    const order: string[] = [],
      deps = stubDeps({
        fetchResource: async (url) => {
          order.push(url);
          await new Promise((resolve) => setTimeout(resolve, url.endsWith("slow.png") ? 30 : 0));
          return { data: imageBytes, mime: "image/png" };
        },
        executeCapture: async () => ({
          ...payload(),
          pageHtml: '<img src="onefile-resource-0"><img src="onefile-resource-1"><img src="onefile-resource-2">',
          resources: [
            { url: "https://example.com/slow.png", kind: "image" as const },
            { url: "https://example.com/a.png", kind: "image" as const },
            { url: "https://example.com/b.png", kind: "image" as const },
          ],
        }),
      });
    const outcome = await Effect.runPromise(saveTab({ id: 12 }, deps, new Map()));
    expect(outcome.degraded).toBe(false);
    expect(order).toContain("https://example.com/slow.png");
    const stored = deps.downloads.at(0),
      archiveBytes = new Uint8Array(await stored?.blob.arrayBuffer() ?? []),
      directory = readStoredArchive(archiveBytes);
    expect(directory.entries.map((entry) => entry.name)).toEqual([
      "resources/0.png",
      "resources/1.png",
      "resources/2.png",
      "metadata.json",
    ]);
  });

  it("resolves every token when a page has more than ten resources", async () => {
    const indexes = Array.from({ length: 12 }, (_, index) => index);
    const deps = stubDeps({
      executeCapture: async () => ({
        ...payload(),
        pageHtml: indexes.map((index) => `<img src="onefile-resource-${index}">`).join(""),
        resources: indexes.map((index) => ({ url: `https://example.com/${index}.png`, kind: "image" as const })),
      }),
    });
    await Effect.runPromise(saveTab({ id: 13 }, deps, new Map()));
    const html = await deps.downloads.at(0)?.blob.text() ?? "";
    for (const index of indexes) expect(html).toContain(`src="resources/${index}.png"`);
  });

  it("downloads archives above the old data-url cap through the blob transport", async () => {
    const deps = stubDeps({
      fetchResource: async () => ({ data: new Uint8Array(2_000_000), mime: "image/png" }),
    });
    const outcome = await Effect.runPromise(saveTab({ id: 10 }, deps, new Map()));
    expect(outcome.degraded).toBe(false);
    expect(deps.downloads).toHaveLength(1);
    expect(deps.states.at(-1)).toMatchObject({ tabId: 10, badge: "" });
  });

  it("fails loudly with an action state when the download transport refuses", async () => {
    const inFlight = new Map<number, string>(),
      deps = stubDeps({
        downloadBlob: async () => {
          throw new Error("nope");
        },
      });
    const error = await Effect.runPromise(saveTab({ id: 14, url: "https://example.com/page" }, deps, inFlight).pipe(Effect.flip));
    expect(error).toMatchObject({ _tag: "DownloadFailedError", kind: "rejected" });
    expect(deps.states.at(-1)).toMatchObject({ tabId: 14, title: "Onefile download failed", badge: "!" });
    expect(inFlight.has(14)).toBe(false);
  });

  it("sanitizes hostile and empty titles into the chartered filename shape", async () => {
    const hostile = stubDeps({
      executeCapture: async () => ({ ...payload(), title: 'a<b>c:d"e/f\\g|h?i*j   k' }),
    }),
      hostileOutcome = await Effect.runPromise(
        saveTab({ id: 15, url: "https://example.com/page" }, hostile, new Map()),
      );
    expect(hostileOutcome.filename).toBe(buildArchiveFilename('a<b>c:d"e/f\\g|h?i*j   k', new Date(capturedAtMs)));
    expect(hostileOutcome.filename).toBe("abcdefghij k (2024-05-01 10-20-30).u.zip.html");
    const empty = stubDeps({ executeCapture: async () => ({ ...payload(), title: "   " }) }),
      emptyOutcome = await Effect.runPromise(
        saveTab({ id: 16, url: "https://example.com/page" }, empty, new Map()),
      );
    expect(emptyOutcome.filename).toBe("Untitled page (2024-05-01 10-20-30).u.zip.html");
  });

  it("names entries from the mime map with url-extension and bin fallbacks", async () => {
    const deps = stubDeps({
      executeCapture: async () => ({
        ...payload(),
        pageHtml: '<img src="onefile-resource-0"><img src="onefile-resource-1"><img src="onefile-resource-2">',
        resources: [
          { url: "https://example.com/a.jpeg", kind: "image" as const },
          { url: "https://example.com/b.custom", kind: "image" as const },
          { url: "https://example.com/c", kind: "image" as const },
        ],
      }),
      fetchResource: async (url) =>
        url.endsWith("a.jpeg")
          ? { data: imageBytes, mime: "image/png" }
          : url.endsWith("b.custom")
            ? { data: imageBytes, mime: "application/octet-stream" }
            : { data: imageBytes, mime: "application/octet-stream" },
    });
    await Effect.runPromise(saveTab({ id: 17, url: "https://example.com/page" }, deps, new Map()));
    const stored = deps.downloads.at(0),
      archiveBytes = new Uint8Array(await stored?.blob.arrayBuffer() ?? []),
      directory = readStoredArchive(archiveBytes);
    expect(directory.entries.map((entry) => entry.name)).toEqual([
      "resources/0.png",
      "resources/1.custom",
      "resources/2.bin",
      "metadata.json",
    ]);
  });

  it("reports per-resource progress in the action title and badge", async () => {
    const deps = stubDeps({
      executeCapture: async () => ({
        ...payload(),
        pageHtml: '<img src="onefile-resource-0"><img src="onefile-resource-1">',
        resources: [
          { url: "https://example.com/a.png", kind: "image" as const },
          { url: "https://example.com/b.png", kind: "image" as const },
        ],
      }),
    });
    await Effect.runPromise(saveTab({ id: 13 }, deps, new Map()));
    const titles = deps.states.map((state) => state.title),
      badges = deps.states.map((state) => state.badge);
    expect(titles).toContain("Onefile is saving… (1/2)");
    expect(titles).toContain("Onefile is saving… (2/2)");
    expect(badges).toContain("50%");
    expect(badges).toContain("100%");
  });
});
