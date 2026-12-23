import assert from "node:assert/strict";
import { test } from "vitest";
import { findImages, resolveImageUrl } from "../src/image-scanner.ts";

const SOURCE = "https://example.com/articles/hello";

test("detects a standard inline image embed", () => {
  const occurrences = findImages("See ![photo](https://example.com/a.jpg) here.");

  assert.equal(occurrences.length, 1);
  assert.equal(occurrences[0]?.alt, "photo");
  assert.equal(occurrences[0]?.destination, "https://example.com/a.jpg");
});

test("does not mistake ordinary links for images", () => {
  assert.equal(findImages("[text](https://example.com/a.jpg)").length, 0);
  assert.equal(findImages("!![x](https://example.com/a.jpg)").length, 1);
});

test("does not treat escaped image syntax as an image", () => {
  assert.equal(findImages(String.raw`\![x](https://example.com/a.jpg)`).length, 0);
  assert.equal(findImages(String.raw`\\![x](https://example.com/a.jpg)`).length, 1);
});

test("ignores wikilink embeds", () => {
  assert.equal(findImages("See ![[foo.webp]] here.").length, 0);
});

test("tolerates an empty alt string", () => {
  const occurrences = findImages("![](https://example.com/a.jpg)");

  assert.equal(occurrences.length, 1);
  assert.equal(occurrences[0]?.alt, "");
});

test("supports angle-bracket destinations and optional titles", () => {
  const occurrences = findImages(
    '![a](<https://example.com/a b.jpg> "A title") and ![b](https://example.com/c.jpg \'t\')',
  );

  assert.equal(occurrences.length, 2);
  assert.equal(occurrences[0]?.destination, "https://example.com/a b.jpg");
  assert.equal(occurrences[1]?.destination, "https://example.com/c.jpg");
});

test("does not truncate URLs containing parentheses", () => {
  const occurrences = findImages(
    String.raw`![a](https://example.com/img_(1).jpg) ![b](https://example.com/a\(b\).jpg)`,
  );

  assert.equal(occurrences.length, 2);
  assert.equal(occurrences[0]?.destination, "https://example.com/img_(1).jpg");
  assert.equal(
    resolveImageUrl(occurrences[1]?.destination ?? "", SOURCE),
    "https://example.com/a(b).jpg",
  );
});

test("ignores image syntax inside fenced code", () => {
  const markdown = [
    "```markdown",
    "![code](https://example.com/code.jpg)",
    "```",
    "",
    "~~~",
    "![tilde](https://example.com/tilde.jpg)",
    "~~~",
    "",
    "![real](https://example.com/real.jpg)",
  ].join("\n");

  assert.deepEqual(
    findImages(markdown).map((occurrence) => occurrence.destination),
    ["https://example.com/real.jpg"],
  );
});

test("ignores image syntax inside inline code", () => {
  const occurrences = findImages(
    "`![code](https://example.com/code.jpg)` and ``![more](https://example.com/m.jpg)``",
  );

  assert.equal(occurrences.length, 0);
});

test("resolves relative destinations against the source page", () => {
  assert.equal(
    resolveImageUrl("/images/a.jpg", SOURCE),
    "https://example.com/images/a.jpg",
  );
  assert.equal(
    resolveImageUrl("../up.jpg", "https://example.com/articles/2024/hello"),
    "https://example.com/articles/up.jpg",
  );
});

test("resolves protocol-relative destinations", () => {
  assert.equal(
    resolveImageUrl("//cdn.example.com/a.jpg", SOURCE),
    "https://cdn.example.com/a.jpg",
  );
});

test("leaves non-web destinations alone", () => {
  for (const destination of [
    "",
    "#fragment",
    "data:image/png;base64,AAAA",
    "file:///tmp/a.jpg",
    "javascript:alert(1)",
    "obsidian://open?vault=x",
  ]) {
    assert.equal(resolveImageUrl(destination, SOURCE), null, destination);
  }
});

const HOSTILE_OPENER_COUNT = 100_000;
const HOSTILE_TIME_LIMIT_MS = 2_000;
const VALID_IMAGE = "![ok](https://example.com/ok.jpg)";

function scanTimed(markdown: string) {
  const startedAt = performance.now();
  const occurrences = findImages(markdown);
  return { occurrences, elapsedMs: performance.now() - startedAt };
}

const hostileInputs: Array<[string, string]> = [
  ["unterminated destinations on one line", "![a](".repeat(HOSTILE_OPENER_COUNT)],
  ["unterminated alt text", "![".repeat(HOSTILE_OPENER_COUNT)],
  ["nested alt brackets", "![[".repeat(HOSTILE_OPENER_COUNT)],
  ["unterminated parenthesized titles", "![a](x (".repeat(HOSTILE_OPENER_COUNT)],
  ["unterminated image links", "[![a](x)](".repeat(HOSTILE_OPENER_COUNT)],
];

test.each(hostileInputs)("scans %s in bounded time", { timeout: 120_000 }, (name, hostile) => {
  const { occurrences, elapsedMs } = scanTimed(`${hostile}\n${VALID_IMAGE}`);

  assert.equal(occurrences.at(-1)?.destination, "https://example.com/ok.jpg");
  assert.ok(elapsedMs < HOSTILE_TIME_LIMIT_MS, `scan took ${Math.round(elapsedMs)} ms for ${name}`);
});
