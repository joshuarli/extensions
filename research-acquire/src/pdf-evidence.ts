import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

export const PDF_EXTRACTOR = Object.freeze({
  name: "pypdf",
  version: "6.21.4",
  sourceSha256: "b94ab71fd0e7d30d63b7c9a995cc06af016ef5e4736ad6f753b4112813c50ec1",
} as const);

export const PDF_EVIDENCE_LIMITS = Object.freeze({ inputBytes: 8 * 1024 * 1024, pages: 64, textBytes: 64 * 1024 });
const { inputBytes, pages: maxPages, textBytes } = PDF_EVIDENCE_LIMITS;
const runtime = "/opt/codex/runtimes/codex-primary-runtime/dependencies/python";
const worker = fileURLToPath(new URL("./pdf-worker.py", import.meta.url));
const exec = promisify(execFile);

interface PdfPageLocator {
  page: number;
  /** Half-open byte range in UTF-8 extraction text. Separator bytes are outside the ranges. */
  startByte: number;
  endByte: number;
  /** Raster paint is checked on pages that yielded no text. */
  rasterDetected: boolean;
}

type PdfExtraction =
  | { status: "text" | "image-only" | "no-text"; text: string; pages: PdfPageLocator[] }
  | { status: "unsupported" | "truncated" | "over-budget" | "failed"; reason: string };

interface PdfEvidence {
  /** Oversized input stays with the caller and is rejected before copying or hashing. */
  original: { bytes: Uint8Array; sha256: string } | null;
  extractor: typeof PDF_EXTRACTOR;
  extraction: PdfExtraction;
}

const workerFailures = new Map<string, PdfExtraction>([
  ...["extractor-integrity", "parse", "parser-warning"].map((reason) => [reason, { status: "failed", reason }] as const),
  ...["encrypted", "unsupported-feature"].map((reason) => [reason, { status: "unsupported", reason }] as const),
  ...["input-bytes", "pages", "text-bytes", "worker-limit"].map((reason) => [reason, { status: "over-budget", reason }] as const),
]);

function decodeResult(wire: unknown): PdfExtraction {
  const invalid = { status: "failed", reason: "invalid-worker-output" } as const;
  if (typeof wire !== "object" || wire === null || !("status" in wire)) return invalid;
  if (wire.status !== "pages") {
    const result = "reason" in wire && typeof wire.reason === "string" ? workerFailures.get(wire.reason) : undefined;
    return result && result.status === wire.status ? result : invalid;
  }
  if (!("pages" in wire) || !Array.isArray(wire.pages) || wire.pages.length > maxPages) return invalid;
  const pages: PdfPageLocator[] = [];
  const text: string[] = [];
  let offset = 0;
  for (const page of wire.pages as unknown[]) {
    if (typeof page !== "object" || page === null || !("text" in page) || !("raster" in page) ||
        typeof page.text !== "string" || !page.text.isWellFormed() || typeof page.raster !== "boolean") return invalid;
    const end = offset + Buffer.byteLength(page.text);
    if (end > textBytes) return { status: "over-budget", reason: "text-bytes" };
    pages.push({ page: pages.length + 1, startByte: offset, endByte: end, rasterDetected: page.raster });
    text.push(page.text);
    offset = end + 2;
  }
  if (text.some(Boolean)) return { status: "text", text: text.join("\n\n"), pages };
  for (const page of pages) page.startByte = page.endByte = 0;
  return { status: pages.length > 0 && pages.every((page) => page.rasterDetected) ? "image-only" : "no-text", text: "", pages };
}

/** Classic BPF for setpriv. Reject compat architectures and x32 syscalls.
 * The child inherits only local stdio. Block socket syscalls and io_uring.
 */
function offlineFilter(): Buffer {
  const deny = 0x00050001; // SECCOMP_RET_ERRNO | EPERM
  const program = [[0x20, 0, 0, 4], [0x15, 1, 0, 0xc000003e], [6, 0, 0, 0x80000000], // AUDIT_ARCH_X86_64
    [0x20, 0, 0, 0], [0x35, 0, 1, 0x40000000], [6, 0, 0, deny]];
  const socketCalls = [41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 288, 299, 307];
  const ioUringCalls = [425, 426, 427];
  for (const syscall of [...socketCalls, ...ioUringCalls]) program.push([0x15, 0, 1, syscall], [6, 0, 0, deny]);
  program.push([6, 0, 0, 0x7fff0000]); // SECCOMP_RET_ALLOW
  const filter = Buffer.alloc(program.length * 8);
  program.forEach(([opcode = 0, yes = 0, no = 0, value = 0], index) => {
    const offset = index * 8;
    filter.writeUInt16LE(opcode, offset);
    filter.writeUInt8(yes, offset + 2);
    filter.writeUInt8(no, offset + 3);
    filter.writeUInt32LE(value, offset + 4);
  });
  return filter;
}

async function runWorker(bytes: Uint8Array): Promise<PdfExtraction> {
  if (process.platform !== "linux" || process.arch !== "x64") return { status: "unsupported", reason: "runtime" };
  let scratch: string | undefined;
  try {
    scratch = await mkdtemp(join(tmpdir(), "r3-pdf-"));
    const filter = join(scratch, "offline.bpf");
    await writeFile(filter, offlineFilter(), { flag: "wx", mode: 0o600 });
    const subprocess = exec("/usr/bin/setpriv", [
      "--no-new-privs", "--seccomp-filter", filter, join(runtime, "bin", "python3.12"),
      "-I", "-S", "-B", "-X", "pycache_prefix=" + join(scratch, "pycache"), worker,
      join(runtime, "lib", "python3.12", "site-packages", "pypdf"), PDF_EXTRACTOR.sourceSha256, PDF_EXTRACTOR.version,
      String(inputBytes), String(maxPages), String(textBytes),
    ], { cwd: scratch, env: { LC_ALL: "C.UTF-8" }, timeout: 5000, killSignal: "SIGKILL", maxBuffer: 512 * 1024, encoding: "buffer" });
    subprocess.child.stdin?.on("error", () => {}); // Worker may fail before consuming stdin.
    subprocess.child.stdin?.end(bytes);
    const { stdout } = await subprocess;
    return decodeResult(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(stdout)));
  } catch (error) {
    if (error instanceof Error) {
      if (("killed" in error && error.killed === true) || ("signal" in error && error.signal === "SIGXCPU") ||
          ("code" in error && error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")) {
        return { status: "over-budget", reason: "worker-limit" };
      }
    }
    return { status: "failed", reason: "worker" };
  } finally {
    if (scratch) await rm(scratch, { recursive: true, force: true });
  }
}

export async function extractPdfEvidence(input: Uint8Array): Promise<PdfEvidence> {
  const extractor = PDF_EXTRACTOR;
  if (input.byteLength > inputBytes) return { original: null, extractor, extraction: { status: "over-budget", reason: "input-bytes" } };
  const bytes = Buffer.from(input);
  const original = { bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
  if (!/^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/u.test(bytes.toString("latin1", 0, 9))) {
    return { original, extractor, extraction: { status: "unsupported", reason: "header" } };
  }
  let end = bytes.length;
  while (end > 0 && "\0\t\n\f\r ".includes(String.fromCharCode(bytes[end - 1] ?? -1))) end--;
  if (end < 5 || bytes.toString("latin1", end - 5, end) !== "%%EOF") {
    return { original, extractor, extraction: { status: "truncated", reason: "missing-final-eof" } };
  }
  const extraction = await runWorker(bytes).catch(() => ({ status: "failed", reason: "scratch-cleanup" }) as const);
  return { original, extractor, extraction };
}
