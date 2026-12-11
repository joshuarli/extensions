import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync, type BigIntStats } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { EVIDENCE_DERIVATIVE_LIMITS as limits } from "./evidence-derivative.ts";
import { DEFUDDLE_SIDECAR_PATH, MAX_DEFUDDLE_ARCHIVE_BYTES, type ExecuteDefuddle } from "./onefile-evidence.ts";

const jsonBytes = 2 * 1024 * 1024;
const maxToolBytes = 256 * 1024 * 1024;

type ToolPin = { path: string; sha256: string };
type PinnedTool = { file: FileHandle; stat: BigIntStats; name: string; sha256: string };
export class OnefileToolPinError extends Error {}

function checkPinnedTool({ file, stat, name }: PinnedTool): void {
  const current = fstatSync(file.fd, { bigint: true });
  if (stat.size !== current.size || stat.mtimeNs !== current.mtimeNs || stat.ctimeNs !== current.ctimeNs) {
    throw new OnefileToolPinError("The verified " + name + " executable changed.");
  }
}

async function openPinnedTool(name: string, { path, sha256 }: ToolPin): Promise<PinnedTool> {
  if (!isAbsolute(path) || !/^[a-f0-9]{64}$/u.test(sha256)) {
    throw new OnefileToolPinError("Configure an absolute " + name + " path and its approved SHA-256 digest.");
  }
  let file: FileHandle | undefined;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await file.stat({ bigint: true });
    if (!stat.isFile() || !(stat.mode & 0o111n) || stat.size < 4n || stat.size > BigInt(maxToolBytes)) {
      throw new OnefileToolPinError("Expected a bounded executable file for " + name + ".");
    }
    const buffer = Buffer.alloc(1024 * 1024);
    const hash = createHash("sha256");
    const size = Number(stat.size);
    for (let offset = 0; offset < size;) {
      const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, size - offset), offset);
      if (bytesRead === 0) throw new OnefileToolPinError("The " + name + " executable was truncated during verification.");
      if (offset === 0 && (bytesRead < 4 || buffer.readUInt32BE(0) !== 0x7f454c46)) {
        throw new OnefileToolPinError("Expected a Linux ELF executable for " + name + ".");
      }
      hash.update(buffer.subarray(0, bytesRead));
      offset += bytesRead;
    }
    const tool = { file, stat, name, sha256 };
    checkPinnedTool(tool);
    if (hash.digest("hex") !== sha256) throw new OnefileToolPinError("The " + name + " executable does not match its approved SHA-256 digest.");
    return tool;
  } catch (error) {
    await file?.close();
    if (error instanceof OnefileToolPinError) throw error;
    throw new OnefileToolPinError("Could not verify the configured " + name + " executable.", { cause: error });
  }
}

/** Check both operator approvals before starting extraction. Keep the checked files
 * open for the entire run so a replacement pathname cannot redirect execution.
 */
export async function withPinnedCliExecutor<T>(
  pins: { defuddle: ToolPin; pandoc: ToolPin },
  use: (execute: ExecuteDefuddle, version: string) => Promise<T>,
): Promise<T> {
  if (process.platform !== "linux") throw new OnefileToolPinError("Pinned Onefile execution requires Linux.");
  const defuddle = await openPinnedTool("Defuddle", pins.defuddle);
  try {
    const pandoc = await openPinnedTool("Pandoc", pins.pandoc);
    try {
      const version = createHash("sha256").update(defuddle.sha256).update(pandoc.sha256).digest("hex");
      return await use(cliExecutor(defuddle, pandoc), version);
    } finally {
      await pandoc.file.close();
    }
  } finally {
    await defuddle.file.close();
  }
}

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

function cliExecutor(defuddle: PinnedTool, pandoc: PinnedTool): ExecuteDefuddle {
  return async (archiveBytes) => {
    const cwd = mkdtempSync(join(tmpdir(), "r3-defuddle-"));
    try {
      const run = (tool: PinnedTool, args: string[], input?: string) => {
        checkPinnedTool(tool);
        return execFileSync("/proc/self/fd/3", args, {
          cwd, input, env: { LC_ALL: "C.UTF-8" }, timeout: 10_000, killSignal: "SIGKILL",
          maxBuffer: jsonBytes, encoding: "utf8", stdio: ["pipe", "pipe", "pipe", tool.file.fd],
        });
      };
      writeFileSync(join(cwd, "archive.u.zip.html"), archiveBytes, { flag: "wx", mode: 0o600 });
      run(defuddle, ["--json", "--output", "extracted.json", "--images-out", "images", "archive.u.zip.html"]);
      assert.deepEqual(Uint8Array.from(readBounded(join(cwd, "archive.u.zip.html"), MAX_DEFUDDLE_ARCHIVE_BYTES)), archiveBytes);
      const extracted: unknown = JSON.parse(readBounded(join(cwd, "extracted.json"), jsonBytes).toString("utf8"));
      assert(typeof extracted === "object" && extracted !== null && "title" in extracted && "content" in extracted);
      assert(typeof extracted.title === "string" && typeof extracted.content === "string");

      // Pandoc parses only Defuddle's extracted fragment in sandboxed HTML-reader mode.
      const doc: unknown = JSON.parse(run(pandoc, ["--sandbox", "-f", "html", "-t", "json"], extracted.content));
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
      const plain = run(pandoc, ["--sandbox", "-f", "html", "-t", "plain", "--wrap=none"], extracted.content);
      return { title: extracted.title, text: plain.trim() || null, media };
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  };
}
