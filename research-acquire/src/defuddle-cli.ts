import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { closeSync, constants, fstatSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EVIDENCE_DERIVATIVE_LIMITS as limits } from "./evidence-derivative.ts";
import { DEFUDDLE_SIDECAR_PATH, MAX_DEFUDDLE_ARCHIVE_BYTES, type ExecuteDefuddle } from "./onefile-evidence.ts";

const jsonBytes = 2 * 1024 * 1024;

export function readBounded(path: string, maxBytes: number): Buffer {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stats = fstatSync(fd);
    assert(stats.isFile() && stats.size <= maxBytes, "Expected a bounded regular file");
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

function* nodes(value: unknown, depth = 0): Generator<{ t: string; c?: unknown }> {
  assert(depth < 128, "Pandoc document nesting exceeds the test executor limit");
  if (Array.isArray(value)) {
    for (const item of value as unknown[]) yield* nodes(item, depth + 1);
  } else if (typeof value === "object" && value !== null && "t" in value && typeof value.t === "string") {
    const c = "c" in value ? value.c : undefined;
    yield { t: value.t, c };
    yield* nodes(c, depth + 1);
  }
}

export function cliExecutor(defuddle: string, pandocPath: string): ExecuteDefuddle {
  return async (archiveBytes) => {
    const cwd = mkdtempSync(join(tmpdir(), "r3-defuddle-"));
    try {
      const run = (file: string, args: string[], input?: string) => execFileSync(file, args, {
        cwd, input, env: { LC_ALL: "C.UTF-8" }, timeout: 10_000, killSignal: "SIGKILL",
        maxBuffer: jsonBytes, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
      });
      writeFileSync(join(cwd, "archive.u.zip.html"), archiveBytes, { flag: "wx", mode: 0o600 });
      run(defuddle, ["--json", "--output", "extracted.json", "--images-out", "images", "archive.u.zip.html"]);
      assert.deepEqual(Uint8Array.from(readBounded(join(cwd, "archive.u.zip.html"), MAX_DEFUDDLE_ARCHIVE_BYTES)), archiveBytes);
      const extracted: unknown = JSON.parse(readBounded(join(cwd, "extracted.json"), jsonBytes).toString("utf8"));
      assert(typeof extracted === "object" && extracted !== null && "title" in extracted && "content" in extracted);
      assert(typeof extracted.title === "string" && typeof extracted.content === "string");

      // Pandoc parses only Defuddle's extracted fragment in sandboxed HTML-reader mode.
      const doc: unknown = JSON.parse(run(pandocPath, ["--sandbox", "-f", "html", "-t", "json"], extracted.content));
      assert(typeof doc === "object" && doc !== null && "blocks" in doc && Array.isArray(doc.blocks));
      const media = [];
      const sidecars = new Map<string, Uint8Array | null>();
      for (const node of nodes(doc.blocks)) {
        if (node.t !== "Image") continue;
        assert(Array.isArray(node.c) && Array.isArray(node.c[2]));
        const path: unknown = node.c[2][0];
        if (typeof path !== "string" || path.length > limits.fieldBytes || !DEFUDDLE_SIDECAR_PATH.test(path)) continue;
        assert(media.length < limits.selectedMedia, "Defuddle image reference limit exceeded");
        if (!sidecars.has(path)) {
          try {
            sidecars.set(path, readBounded(join(cwd, path), limits.pngInputBytes));
          } catch (error) {
            if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
            sidecars.set(path, null);
          }
        }
        const alt = Array.from(nodes(node.c[1]), (part) =>
          part.t === "Str" && typeof part.c === "string" ? part.c : part.t === "Space" ? " " : "").join("");
        media.push({ path, alt, bytes: sidecars.get(path) ?? null });
      }
      const plain = run(pandocPath, ["--sandbox", "-f", "html", "-t", "plain", "--wrap=none"], extracted.content);
      return { title: extracted.title, text: plain.trim() || null, media };
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  };
}
