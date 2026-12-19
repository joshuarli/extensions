import { describe, expect, it } from "vitest";
import { explodeArchive } from "../../onefile-core/src/explode.ts";
import { buildInlinePolyglot, buildPolyglot, type PolyglotRequest } from "../../onefile-core/src/polyglot.ts";

const textDecoder = new TextDecoder(),
  imageBytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3]),
  secondBytes = new Uint8Array([255, 0, 128]),
  request: PolyglotRequest = {
    pageHtml:
      '<!DOCTYPE html><html><head><title>Sample</title></head><body><p>hello</p><img src="resources/0.png"><img src="resources/1.png"></body></html>',
    loaderSource: "globalThis.loaderRan = true;",
    resources: [
      { name: "resources/0.png", mime: "image/png", data: imageBytes },
      { name: "resources/1.png", mime: "image/png", data: secondBytes },
    ],
    sourceUrl: "https://example.com/",
    capturedAtMs: 1_700_000_000_000,
    unresolved: [],
  };

describe("explodeArchive", () => {
  it.each([
    ["appended", buildPolyglot],
    ["inline", buildInlinePolyglot],
  ] as const)("exports renderable markup and resources from a %s archive", async (_label, build) => {
    const exploded = await explodeArchive((await build(request)).fileBytes),
      html = textDecoder.decode(exploded.html);
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html.trimEnd().endsWith("</html>")).toBe(true);
    expect(html).toContain('src="resources/0.png"');
    for (const marker of ["onefile-loader", "onefile-metadata", "onefile-banner", "onefile-payload"]) {
      expect(html).not.toContain(marker);
    }
    expect(exploded.files.map((file) => file.name)).toEqual(["resources/0.png", "resources/1.png"]);
    expect(exploded.files.map((file) => file.mime)).toEqual(["image/png", "image/png"]);
    expect(exploded.files[0]?.data).toEqual(imageBytes);
    expect(exploded.files[1]?.data).toEqual(secondBytes);
    expect(exploded.metadata).toEqual({
      sourceUrl: "https://example.com/",
      capturedAtMs: 1_700_000_000_000,
      unresolved: [],
    });
  });

  it("rejects bytes that are neither format", async () => {
    await expect(explodeArchive(new TextEncoder().encode("<html>plain</html>"))).rejects.toThrow();
  });
});
