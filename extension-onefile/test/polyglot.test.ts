import { describe, expect, it } from "vitest";
import {
  buildInlinePolyglot,
  buildPolyglot,
  containsAsciiInsensitive,
  fillLoaderSlot,
  injectLoaderSlot,
  injectMetadataSlot,
  selectZipWrapper,
  type PolyglotUnresolved,
} from "../../onefile-core/src/polyglot.ts";
import { decodeBase64, encodeBase64 } from "../../onefile-core/src/base64.ts";
import { extractStoredEntry, readStoredArchive } from "../../onefile-core/src/zip.ts";

const textDecoder = new TextDecoder();

const samplePage =
  '<!DOCTYPE html><html><head><title>Sample</title></head><body><p>hello</p><img src="onefile-resource-0"></body></html>';

describe("loader slot", () => {
  it("lands before the body close and fills exactly once", () => {
    const slotted = injectLoaderSlot(samplePage);
    expect(slotted.indexOf('<script id="onefile-loader"></script>')).toBeGreaterThan(-1);
    expect(slotted.indexOf("</body>")).toBeGreaterThan(slotted.indexOf('<script id="onefile-loader"></script>'));
    const filled = fillLoaderSlot(slotted, "globalThis.x = 1;");
    expect(filled).toContain("globalThis.x = 1;");
    expect(filled).not.toContain('<script id="onefile-loader"></script>');
  });

  it("embeds the archive index without breaking script parsing", () => {
    const slotted = injectMetadataSlot(samplePage, {
      sourceUrl: "https://example.com/?a=<b>",
      capturedAtMs: 1,
      unresolvedTotal: 0,
      unresolvedSample: [],
      entries: [],
    });
    expect(slotted).toContain("\\u003cb>");
    expect(slotted).not.toContain("<b>");
  });
});

describe("polyglot archive", () => {
  const imageBytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
  const unresolved = [{ url: "https://example.com/missing.png", reason: "HTTP 404" }];

  async function build(missing: PolyglotUnresolved[] = unresolved) {
    return buildPolyglot({
      pageHtml: samplePage,
      loaderSource: "globalThis.onefileProbe = true;",
      resources: [{ name: "resources/0.png", mime: "image/png", data: imageBytes }],
      sourceUrl: "https://example.com/",
      capturedAtMs: 1_700_000_000_000,
      unresolved: missing,
    });
  }

  it("parses through the appended zip with file-absolute offsets", async () => {
    const archive = await build(),
      directory = readStoredArchive(archive.fileBytes);
    expect(directory.entries.map((entry) => entry.name)).toEqual(["resources/0.png", "metadata.json"]);
    await expect(extractStoredEntry(directory, "resources/0.png")).resolves.toEqual(imageBytes);
    const expected = {
      generator: "extension-onefile",
      layout: "appended",
      prefixLength: archive.prefixLength,
      sourceUrl: "https://example.com/",
      capturedAtMs: 1_700_000_000_000,
      entries: [{ name: "resources/0.png", mime: "image/png", size: 7, crc32: 3348211467 }],
      unresolved,
    };
    const storedMetadata: unknown = JSON.parse(textDecoder.decode(await extractStoredEntry(directory, "metadata.json")));
    expect(storedMetadata).toEqual(expected);
    expect(archive.metadata).toEqual(expected);
    expect(textDecoder.decode(archive.fileBytes.subarray(-3))).toBe("-->");
  });

  it("embeds a bounded unresolved sample and preserves the full archive index", async () => {
    const missing = Array.from({ length: 26 }, (_, index) => ({
      url: `https://example.com/missing-${index}.png`,
      reason: "HTTP 404",
    }));
    const archive = await build(missing);
    const prefixText = textDecoder.decode(archive.fileBytes.subarray(0, archive.prefixLength));
    const match = /<script id="onefile-metadata" type="application\/json">([^]*?)<\/script>/.exec(prefixText);
    expect(match).not.toBeNull();
    const embedded: unknown = JSON.parse(match?.[1] ?? "");
    expect(embedded).toEqual({
      sourceUrl: "https://example.com/",
      capturedAtMs: 1_700_000_000_000,
      unresolvedTotal: 26,
      unresolvedSample: missing.slice(0, 25),
      entries: [{ name: "resources/0.png", mime: "image/png" }],
    });
    const directory = readStoredArchive(archive.fileBytes);
    const storedMetadata: unknown = JSON.parse(textDecoder.decode(await extractStoredEntry(directory, "metadata.json")));
    expect(storedMetadata).toMatchObject({ unresolved: missing });
  });

  it("selects the comment wrapper for clean bytes and later wrappers for hostile bytes", () => {
    const clean = selectZipWrapper(new Uint8Array([1, 2, 3]));
    expect(clean).toEqual({ open: "<!--", close: "-->" });
    const hostile = selectZipWrapper(new TextEncoder().encode("a --> b </script> c </style> d"));
    expect(hostile).toEqual({ open: "<noframes>", close: "</noframes>" });
    expect(containsAsciiInsensitive(new TextEncoder().encode("x </SCRIPT> y"), "</script")).toBe(true);
  });

  it("reports no wrapper when every candidate is forbidden by the bytes", async () => {
    const forbidden = new TextEncoder().encode(
      "<!-- --> --!> </script> </style> </noframes> </noembed> </iframe>",
    );
    expect(selectZipWrapper(forbidden)).toBeNull();
    await expect(buildPolyglot({
      pageHtml: samplePage,
      loaderSource: "/*loader*/",
      resources: [{ name: "resources/0.bin", mime: "application/octet-stream", data: forbidden }],
      sourceUrl: "https://example.com/",
      capturedAtMs: 1_700_000_000_000,
      unresolved: [],
    })).rejects.toThrow("No HTML wrapper hides this archive without breaking parsing.");
  });

  it("falls back past the comment wrapper when resource bytes close it", async () => {
    const hostileBytes = new TextEncoder().encode("-->"),
      archive = await buildPolyglot({
        pageHtml: samplePage,
        loaderSource: "/*loader*/",
        resources: [{ name: "resources/0.bin", mime: "application/octet-stream", data: hostileBytes }],
        sourceUrl: "https://example.com/",
        capturedAtMs: 1_700_000_000_000,
        unresolved: [],
      }),
      directory = readStoredArchive(archive.fileBytes);
    expect(directory.entries.map((entry) => entry.name)).toContain("resources/0.bin");
    const prefixText = textDecoder.decode(archive.fileBytes.subarray(0, archive.prefixLength));
    expect(prefixText.endsWith('<script type="onefile-data">')).toBe(true);
  });

  it("converges on file-absolute offsets when a large prefix forces a later wrapper", async () => {
    const largePage = `${samplePage}${"x".repeat(120_000)}`;
    const hostileBytes = new TextEncoder().encode("--> </script> </style> </noframes>");
    const archive = await buildPolyglot({
      pageHtml: largePage,
      loaderSource: "/*loader*/",
      resources: [{ name: "resources/0.bin", mime: "application/octet-stream", data: hostileBytes }],
      sourceUrl: "https://example.com/",
      capturedAtMs: 1_700_000_000_000,
      unresolved: [],
    });
    const prefixText = textDecoder.decode(archive.fileBytes.subarray(0, archive.prefixLength));
    expect(prefixText).toContain("<!DOCTYPE html>");
    expect(archive.metadata.prefixLength).toBe(archive.prefixLength);
    expect(archive.prefixLength).toBeGreaterThan(120_000);
    const directory = readStoredArchive(archive.fileBytes);
    await expect(extractStoredEntry(directory, "resources/0.bin")).resolves.toEqual(hostileBytes);
    const storedMetadata: unknown = JSON.parse(textDecoder.decode(await extractStoredEntry(directory, "metadata.json")));
    expect(storedMetadata).toMatchObject({ prefixLength: archive.prefixLength });
  });

  it("picks a wrapper that stays clean at its own file-absolute offsets", async () => {
    const pageHtml = `<!DOCTYPE html><html><head><title>t</title></head><body>${"x".repeat(4_074_038)}</body></html>`;
    const archive = await buildPolyglot({
      pageHtml,
      loaderSource: "/*loader*/",
      resources: [{ name: "resources/0.bin", mime: "application/octet-stream", data: new Uint8Array([0]) }],
      sourceUrl: "https://example.com/",
      capturedAtMs: 1_700_000_000_000,
      unresolved: [],
    });
    expect(archive.metadata.prefixLength).toBe(archive.prefixLength);
    const directory = readStoredArchive(archive.fileBytes);
    await expect(extractStoredEntry(directory, "resources/0.bin")).resolves.toEqual(new Uint8Array([0]));
    const storedMetadata: unknown = JSON.parse(textDecoder.decode(await extractStoredEntry(directory, "metadata.json")));
    expect(storedMetadata).toMatchObject({ prefixLength: archive.prefixLength });
  });

  it("keeps the html prefix renderable and resource bytes out of it", async () => {
    const archive = await build(),
      prefixText = textDecoder.decode(archive.fileBytes.subarray(0, archive.prefixLength));
    expect(prefixText).toContain("<!DOCTYPE html>");
    expect(prefixText).toContain("globalThis.onefileProbe = true;");
    expect(prefixText).toContain('id="onefile-metadata"');
    const base64Image = Buffer.from(imageBytes).toString("base64");
    expect(prefixText).not.toContain(base64Image);
  });
});

describe("inline archive", () => {
  const imageBytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);

  async function buildInline() {
    return buildInlinePolyglot({
      pageHtml: samplePage,
      loaderSource: "globalThis.onefileProbe = true;",
      resources: [{ name: "resources/0.png", mime: "image/png", data: imageBytes }],
      sourceUrl: "https://example.com/",
      capturedAtMs: 1_700_000_000_000,
      unresolved: [],
    });
  }

  it("embeds a base64 payload that decodes to the same stored zip", async () => {
    const archive = await buildInline(),
      text = textDecoder.decode(archive.fileBytes),
      match = /<script id="onefile-payload" type="application\/base64">([\s\S]*?)<\/script>/.exec(text);
    expect(match).not.toBeNull();
    const directory = readStoredArchive(decodeBase64(match?.[1] ?? ""));
    expect(directory.entries.map((entry) => entry.name)).toEqual(["resources/0.png", "metadata.json"]);
    await expect(extractStoredEntry(directory, "resources/0.png")).resolves.toEqual(imageBytes);
    expect(JSON.parse(textDecoder.decode(await extractStoredEntry(directory, "metadata.json")))).toEqual({
      generator: "extension-onefile",
      layout: "inline",
      sourceUrl: "https://example.com/",
      capturedAtMs: 1_700_000_000_000,
      entries: [{ name: "resources/0.png", mime: "image/png", size: 7, crc32: 3348211467 }],
      unresolved: [],
    });
  });

  it("keeps the payload out of the renderable prefix", async () => {
    const archive = await buildInline(),
      prefixText = textDecoder.decode(archive.fileBytes.subarray(0, archive.prefixLength));
    expect(prefixText.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(prefixText.endsWith("</html>")).toBe(true);
    expect(prefixText).toContain("globalThis.onefileProbe = true;");
    expect(prefixText).not.toContain("onefile-payload");
    expect(archive.fileBytes.length).toBeGreaterThan(archive.prefixLength);
  });

  it("round-trips base64 across chunk boundaries", () => {
    for (const length of [0, 1, 2, 3, 4, 5, 1000, 24_577, 1_000_003]) {
      const bytes = Uint8Array.from({ length }, (_, index) => (index * 37) % 256);
      expect(decodeBase64(encodeBase64(bytes))).toEqual(bytes);
    }
  });
});
