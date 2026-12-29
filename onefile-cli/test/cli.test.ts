import { describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { explodeArchive } from "../../onefile-core/src/explode.ts";
import { extractStoredEntry, readStoredArchive } from "../../onefile-core/src/zip.ts";
import { help, outputDirectory, parseArgs } from "../reference/args.ts";
import { explode, explodedName } from "../reference/explode.ts";
import { main } from "../reference/main.ts";
import { repack, repackedFilename } from "../reference/repack.ts";
import { assembleCapture } from "../reference/save.ts";

describe("onefile arguments", () => {
  it("parses both option forms and the documented example", () => {
    expect(parseArgs(["save", "https://example.com/", "--out", "./saved"], {}).kind).toBe("save");
    expect(parseArgs(["save", "https://example.com/", "--backend=bctl", "--session", "work"], {})).toMatchObject({ options: { backend: "bctl", session: "work" } });
    expect(help).toContain("pnpm dl onefile save https://example.com/ --out ./saved");
    expect(parseArgs(["save", "-h"])).toEqual({ kind: "help" });
    expect(parseArgs([])).toEqual({ kind: "help" });
  });
  it("rejects invalid input", () => {
    for (const args of [["save"], ["save", "file:///a"], ["save", "https://example.com", "--out"], ["save", "https://example.com", "--bad"], ["save", "https://example.com", "--out=a", "--out=b"]]) expect(() => parseArgs(args, {})).toThrow();
  });
  it("chooses output directory by precedence", () => {
    expect(outputDirectory(undefined, { DL_ROOT: "/data" })).toBe("/data/onefile");
    expect(outputDirectory(undefined, { DL_ROOT: "/data", ONEFILE_OUT: "/direct" })).toBe("/direct");
    expect(outputDirectory("/explicit", { ONEFILE_OUT: "/direct" })).toBe("/explicit");
  });
  it("parses the portable flag and the explode command", () => {
    expect(parseArgs(["save", "https://example.com/"], {})).toMatchObject({ options: { portable: false } });
    expect(parseArgs(["save", "https://example.com/", "--portable"], {})).toMatchObject({ options: { portable: true } });
    expect(parseArgs(["explode", "saved/Example.u.zip.html"], {})).toEqual({
      kind: "explode",
      options: { archive: resolve("saved/Example.u.zip.html"), out: resolve("saved") },
    });
    expect(parseArgs(["explode", "Example.u.zip.html", "--out", "/exports"], {})).toMatchObject({
      options: { out: "/exports" },
    });
    expect(() => parseArgs(["explode"], {})).toThrow();
  });
  it("parses the repack command and its portable flag", () => {
    expect(parseArgs(["repack", "saved/Example.u.zip.html"], {})).toEqual({
      kind: "repack",
      options: { archive: resolve("saved/Example.u.zip.html"), out: resolve("saved"), portable: false },
    });
    expect(parseArgs(["repack", "Example.u.zip.html", "--portable", "--out", "/exports"], {})).toMatchObject({
      options: { portable: true, out: "/exports" },
    });
    expect(() => parseArgs(["repack"], {})).toThrow();
  });
});

describe("onefile interrupt", () => {
  it("removes its SIGINT listener when main returns", async () => {
    const before = process.listenerCount("SIGINT");
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      expect(await main(["--version"])).toBe(0);
    } finally {
      vi.restoreAllMocks();
    }
    expect(process.listenerCount("SIGINT")).toBe(before);
  });
});

describe("archive assembly", () => {
  it("writes resources and records failures in the embedded zip", async () => {
    const result = await assembleCapture({ pageUrl: "https://example.com/", title: "Example", capturedAtMs: 1700000000000, pageHtml: '<html><head></head><body><img src="onefile-resource-0"><img src="onefile-resource-1"></body></html>', resources: [{ url: "https://example.com/a.png", kind: "image" }, { url: "https://example.com/missing.png", kind: "image" }], unresolved: [] }, "globalThis.loader=true;", async (url) => { if (url.includes("missing")) throw new Error("unavailable"); return { data: new Uint8Array([1, 2, 3]), mime: "image/png" }; });
    const zip = readStoredArchive(result.bytes);
    await expect(extractStoredEntry(zip, "resources/0.png")).resolves.toEqual(new Uint8Array([1, 2, 3]));
    const metadata = JSON.parse(new TextDecoder().decode(await extractStoredEntry(zip, "metadata.json"))) as { unresolved: { url: string; reason: string }[] };
    expect(metadata.unresolved).toEqual([{ url: "https://example.com/missing.png", reason: "unavailable" }]);
    expect(result.missingCount).toBe(1);
    expect(new TextDecoder().decode(result.bytes)).toContain("onefile-missing");
  });

  it("a capture payload cannot grant itself a local-origin resource exception", async () => {
    const payload = { pageUrl: "http://127.0.0.1:8080/", title: "Example", capturedAtMs: 1700000000000,
      pageHtml: '<html><body><img src="onefile-resource-0"></body></html>',
      resources: [{ url: "http://127.0.0.1:8080/a.png", kind: "image" }], unresolved: [] };
    const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(new Uint8Array([1]), {
      headers: { "content-type": "image/png" },
    }));
    try {
      expect((await assembleCapture(payload, "/*loader*/")).missingCount).toBe(1);
      expect((await assembleCapture(payload, "/*loader*/", undefined, "appended", "https://actual.example.com/")).missingCount).toBe(1);
      expect(fetcher).not.toHaveBeenCalled();
      expect((await assembleCapture(payload, "/*loader*/", undefined, "appended", "http://127.0.0.1:8080/")).missingCount).toBe(0);
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally {
      fetcher.mockRestore();
    }
  });

  it("writes a portable archive whose payload is inline", async () => {
    const result = await assembleCapture({ pageUrl: "https://example.com/", title: "Example", capturedAtMs: 1700000000000, pageHtml: '<html><head></head><body><img src="onefile-resource-0"></body></html>', resources: [{ url: "https://example.com/a.png", kind: "image" }], unresolved: [] }, "globalThis.loader=true;", async () => ({ data: new Uint8Array([1, 2, 3]), mime: "image/png" }), "portable");
    const text = new TextDecoder().decode(result.bytes);
    expect(result.filename.endsWith(".portable.html")).toBe(true);
    expect(text).toContain('id="onefile-payload"');
    expect(text).not.toContain("PK\u0003\u0004");
    expect(text).toContain("globalThis.loader=true;");
  });

  it("exports an exploded folder that resolves its resources on disk", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "onefile-explode-"));
    try {
      const payload = { pageUrl: "https://example.com/", title: "Example", capturedAtMs: 1700000000000, pageHtml: '<html><head></head><body><img src="onefile-resource-0"></body></html>', resources: [{ url: "https://example.com/a.png", kind: "image" }], unresolved: [] };
      const archive = await assembleCapture(payload, "/*loader*/", async () => ({ data: new Uint8Array([1, 2, 3]), mime: "image/png" }), "portable");
      const archivePath = join(workspace, archive.filename);
      await writeFile(archivePath, archive.bytes);
      const htmlPath = await explode({ archive: archivePath, out: workspace });
      const html = await readFile(htmlPath, "utf8");
      expect(html).toContain('src="resources/0.png"');
      expect(html).not.toContain("onefile-payload");
      expect(html).not.toContain("onefile-loader");
      const image = await readFile(join(workspace, explodedName(archivePath), "resources/0.png"));
      expect(new Uint8Array(image)).toEqual(new Uint8Array([1, 2, 3]));
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("repacks between layouts without changing the page, files, or metadata", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "onefile-repack-"));
    try {
      const payload = { pageUrl: "https://example.com/", title: "Example", capturedAtMs: 1700000000000, pageHtml: '<html><head></head><body><img src="onefile-resource-0"></body></html>', resources: [{ url: "https://example.com/a.png", kind: "image" }], unresolved: [] };
      const original = await assembleCapture(payload, "/*loader*/", async () => ({ data: new Uint8Array([1, 2, 3]), mime: "image/png" }));
      const originalPath = join(workspace, original.filename);
      await writeFile(originalPath, original.bytes);
      const portablePath = await repack({ archive: originalPath, out: workspace, portable: true });
      expect(portablePath.endsWith(".portable.html")).toBe(true);
      const portable = new Uint8Array(await readFile(portablePath));
      expect(new TextDecoder().decode(portable)).toContain('id="onefile-payload"');
      const before = await explodeArchive(original.bytes),
        after = await explodeArchive(portable);
      expect(new TextDecoder().decode(after.html)).toBe(new TextDecoder().decode(before.html));
      expect(after.files).toEqual(before.files);
      expect(after.metadata).toEqual(before.metadata);
      const appendedPath = await repack({ archive: portablePath, out: workspace, portable: false });
      expect(appendedPath).toBe(join(workspace, repackedFilename(originalPath, false)));
      const roundTrip = await explodeArchive(new Uint8Array(await readFile(appendedPath)));
      expect(roundTrip.files).toEqual(before.files);
      expect(roundTrip.metadata).toEqual(before.metadata);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});
