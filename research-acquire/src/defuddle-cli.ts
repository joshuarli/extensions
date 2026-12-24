import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, mkdtempSync, openSync, readSync, rmSync, writeFileSync, type BigIntStats } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { Schema } from "effect";
import { EVIDENCE_DERIVATIVE_LIMITS as limits } from "./evidence-derivative.ts";
import { MAX_DEFUDDLE_ARCHIVE_BYTES, type ExecuteDefuddle } from "./onefile-evidence.ts";

const jsonBytes = 2 * 1024 * 1024;
const maxToolBytes = 256 * 1024 * 1024;
const decodeFragment = Schema.decodeUnknownSync(Schema.Struct({ title: Schema.String, content: Schema.String }));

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

/** Keep the approved executable open for the entire run so a replacement
 * pathname cannot redirect execution.
 */
export async function withPinnedCliExecutor<T>(
  pin: ToolPin,
  use: (execute: ExecuteDefuddle, version: string) => Promise<T>,
): Promise<T> {
  if (process.platform !== "linux") throw new OnefileToolPinError("Pinned Onefile execution requires Linux.");
  const defuddle = await openPinnedTool("Defuddle", pin);
  try {
    return await use(cliExecutor(defuddle), defuddle.sha256);
  } finally {
    await defuddle.file.close();
  }
}

export function readBounded(path: string, maxBytes: number): Buffer {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stats = fstatSync(fd);
    if (!stats.isFile() || stats.size > maxBytes) throw new RangeError("Expected a bounded regular file");
    const bytes = Buffer.alloc(stats.size);
    for (let offset = 0; offset < bytes.length;) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (count === 0) throw new Error("The bounded file was truncated during reading");
      offset += count;
    }
    if (fstatSync(fd).size !== stats.size) throw new Error("The bounded file changed size during reading");
    return bytes;
  } finally {
    closeSync(fd);
  }
}

function cliExecutor(defuddle: PinnedTool): ExecuteDefuddle {
  return async (archiveBytes) => {
    const cwd = mkdtempSync(join(tmpdir(), "r3-defuddle-"));
    try {
      writeFileSync(join(cwd, "archive.u.zip.html"), archiveBytes, { flag: "wx", mode: 0o600 });
      checkPinnedTool(defuddle);
      execFileSync("/proc/self/fd/3", ["--json", "--output", "extracted.json", "--images-out", "images", "archive.u.zip.html"], {
        cwd, env: { LC_ALL: "C.UTF-8" }, timeout: 10_000, killSignal: "SIGKILL",
        maxBuffer: jsonBytes, stdio: ["pipe", "pipe", "pipe", defuddle.file.fd],
      });
      const preserved = readBounded(join(cwd, "archive.u.zip.html"), MAX_DEFUDDLE_ARCHIVE_BYTES);
      assert.equal(Buffer.compare(preserved, archiveBytes), 0, "Defuddle changed its input archive");
      const extracted = decodeFragment(JSON.parse(readBounded(join(cwd, "extracted.json"), jsonBytes).toString("utf8")));

      const { projectDefuddleFragment } = await import("./defuddle-fragment.ts");
      const { text, images } = projectDefuddleFragment(extracted.content);
      const media = [];
      const sidecars = new Map<string, Uint8Array | null>();
      for (const { path, alt } of images) {
        if (!sidecars.has(path)) {
          try {
            sidecars.set(path, readBounded(join(cwd, path), limits.pngInputBytes));
          } catch (error) {
            if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
            sidecars.set(path, null);
          }
        }
        media.push({ path, alt, bytes: sidecars.get(path) ?? null });
      }
      return { title: extracted.title, text, media };
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  };
}
