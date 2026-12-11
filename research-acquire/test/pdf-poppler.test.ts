import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { extractPdfEvidence, type PdfExtractor } from "../src/pdf-evidence.ts";

const tools = {
  "/usr/bin/pdftotext": "7fe3559cac3ba61dd93650a1ba90499b9fc488184ef8d0f2f1305ddf52c0378b",
  "/usr/bin/pdfimages": "213eba4a36ef021f49a0abc94292a7566baba8dfafef5017467166d9f06074f5",
  "/usr/lib/x86_64-linux-gnu/libpoppler.so.147": "8f199d8f320d485c8a0051676b8a0d6c6019900e5643b685afd7e304250ef340",
};
const fixtures = {
  "pdf-text.pdf": "68fc7de3e781103eca630ef98a592d2fe2bfc476b53dde622b887c4c2319a997",
  "pdf-image-only.pdf": "11eb7b00cd29741e46ebfc13227d65b4a1b6c0e2050e3a02da5d0fb29dfd4eb8",
};
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const exec = promisify(execFile);

// This probe accepts only the two generated fixture hashes. It is not a runner for downloads.
const popplerFixtureProbe: PdfExtractor = {
  identity: { name: "Poppler pdftotext", version: "25.03.0-5+deb13u4", sha256: tools["/usr/bin/pdftotext"] },
  async run(input, limits) {
    if (!Object.values(fixtures).includes(sha256(input))) return { status: "unsupported", reason: "fixture-only" };
    const cwd = await mkdtemp(join(tmpdir(), "r3-poppler-"));
    const deadline = performance.now() + limits.timeoutMs;
    try {
      const run = async (file: "/usr/bin/pdftotext" | "/usr/bin/pdfimages", args: string[]) => {
        const timeout = Math.floor(deadline - performance.now());
        if (timeout <= 0) throw new Error("Fixture deadline expired", { cause: "timeout" });
        const child = exec("/usr/bin/prlimit", ["--as=402653184", "--cpu=3:4", "--fsize=0", "--core=0", "--", file, ...args], {
          cwd, env: { LC_ALL: "C.UTF-8", HOME: cwd, XDG_CACHE_HOME: cwd },
          timeout, killSignal: "SIGKILL", maxBuffer: 2 * limits.textBytes, encoding: "buffer",
        });
        child.child.stdin?.on("error", () => {}); // Worker may exit before reading the fixture.
        child.child.stdin?.end(input);
        const { stdout, stderr } = await child;
        if (stderr.byteLength) throw new Error("Poppler reported a fixture diagnostic");
        return new TextDecoder("utf-8", { fatal: true }).decode(stdout);
      };

      const text = await run("/usr/bin/pdftotext", ["-f", "1", "-l", String(limits.pages + 1), "-enc", "UTF-8", "-eol", "unix", "-", "-"]);
      if (!text.endsWith("\f")) return { status: "failed", reason: "missing-page-separator" };
      const pages = text.slice(0, -1).split("\f").map((text) => ({ text: text.trim(), rasterDetected: false }));
      if (pages.length > limits.pages) return { status: "over-budget", reason: "pages" };
      if (pages.some((page) => !page.text)) {
        const listing = await run("/usr/bin/pdfimages", ["-f", "1", "-l", String(pages.length), "-list", "-"]);
        for (const line of listing.trimEnd().split("\n").slice(2)) {
          const match = /^\s*(\d+)\s+\d+\s+(?:image|mask|smask|stencil)\s/u.exec(line);
          const page = match && pages[Number(match[1]) - 1];
          if (!page) return { status: "failed", reason: "invalid-image-listing" };
          page.rasterDetected = !page.text;
        }
      }
      return { status: "pages", pages };
    } catch (error) {
      if (error instanceof Error) {
        if (error.cause === "timeout" || ("killed" in error && error.killed === true)) return { status: "timeout", reason: "wall-clock" };
        if (("code" in error && error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") ||
            ("signal" in error && error.signal === "SIGXCPU")) return { status: "over-budget", reason: "worker-limit" };
      }
      return { status: "failed", reason: "poppler" };
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  },
};

test("qualifies pinned Poppler on the two known fixture digests", {
  skip: process.env["R3_PDF_POPPLER"] !== "1" && "Set R3_PDF_POPPLER=1 on the pinned Debian AMD64 Cloud worker",
}, async () => {
  assert.equal(process.platform, "linux");
  assert.equal(process.arch, "x64");
  for (const [path, expected] of Object.entries(tools)) assert.equal(sha256(await readFile(path)), expected, path);
  const unknown = await extractPdfEvidence(Buffer.from("%PDF-1.4\n%%EOF\n"), popplerFixtureProbe);
  assert.deepEqual(unknown.extraction, { status: "unsupported", reason: "fixture-only" });
  for (const [name, digest] of Object.entries(fixtures)) {
    const url = new URL("fixtures/" + name, import.meta.url);
    const bytes = await readFile(url);
    assert.equal(sha256(bytes), digest);
    const result = await extractPdfEvidence(bytes, popplerFixtureProbe);
    assert.deepEqual(result.original, { bytes, sha256: digest });
    assert.deepEqual(await readFile(url), bytes);
    if (name === "pdf-text.pdf") {
      assert(bytes.includes("/S /JavaScript") && bytes.includes("SYNTHETIC\\137OPEN\\137ACTION"));
      assert.deepEqual(result.extraction, {
        status: "text", text: "Café field notes.\n\nSecond page.",
        pages: [
          { page: 1, startByte: 0, endByte: 18, rasterDetected: false },
          { page: 2, startByte: 20, endByte: 32, rasterDetected: false },
        ],
      });
    } else {
      assert.deepEqual(result.extraction, {
        status: "image-only", text: "", pages: [{ page: 1, startByte: 0, endByte: 0, rasterDetected: true }],
      });
    }
  }
});
