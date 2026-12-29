import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { extractMediaJobs, sanitizeMediaFilename } from "../../chatgpt-archive-core/src/index.ts";
import { parseArgs } from "../src/args.ts";
import { runDownload } from "../src/download.ts";
import { MEDIA_DIRECTORY, downloadMediaJobs } from "../src/media.ts";
import { createNodeArchiveFs, type ArchiveFs } from "../src/storage.ts";
import { chat, createFakeArchive, createMemoryFs, createReporter, type FakeFs } from "./fakes.ts";

const NOW = Date.parse("2026-11-22T10:30:00Z");
const OUTPUT = join("/downloads", "chatgpt-account-1");
const MEDIA = join(OUTPUT, MEDIA_DIRECTORY);
const MANIFEST = join(OUTPUT, "manifest.json");

const IMAGE_PATH = "/backend-api/files/file-img-1/download";
const VIDEO_PATH = "/backend-api/files/file-vid-2/download";
const LIBRARY_PATH = "/backend-api/files/libfile_3/download";
const IMAGE_FILE = sanitizeMediaFilename("file-img-1");
const VIDEO_FILE = sanitizeMediaFilename("file-vid-2");
const LIBRARY_FILE = sanitizeMediaFilename("libfile_3");

const imageRecord = {
  mapping: {
    n1: {
      message: {
        content: {
          content_type: "multimodal_text",
          parts: [{ content_type: "image_asset_pointer", asset_pointer: "file-service://file-img-1" }],
        },
      },
    },
  },
};
const videoRecord = {
  mapping: {
    n2: {
      message: {
        content: { content_type: "video", asset_pointer: { file_id: "file-vid-2" } },
        metadata: { content_references: [{ library_file_id: "libfile_3" }] },
      },
    },
  },
};

function options(noMedia = false) {
  const parsed = parseArgs(noMedia ? ["download", "--no-media"] : ["download"]);
  if (parsed.kind !== "download") throw new Error("expected a download command");
  return { ...parsed.options, outRoot: "/downloads", noMedia };
}

const archive = () => createFakeArchive({
  active: [chat("a", "Alpha", 100), chat("b", "Bravo", 200)],
  records: { a: imageRecord, b: videoRecord },
  media: {
    [IMAGE_PATH]: new Uint8Array([1, 2, 3]),
    [VIDEO_PATH]: new Error("expired link"),
    [LIBRARY_PATH]: new Uint8Array([9]),
  },
});

describe("media download in the archive CLI", () => {
  it("writes referenced media, reports failures and counts everything in the manifest", async () => {
    const fs = createMemoryFs();
    const reporter = createReporter();
    const summary = await runDownload(
      { options: options() },
      { archive: archive(), fs, reporter, now: () => NOW },
    );

    expect(Array.from(fs.bytes.get(join(MEDIA, IMAGE_FILE)) ?? [])).toEqual([1, 2, 3]);
    expect(Array.from(fs.bytes.get(join(MEDIA, LIBRARY_FILE)) ?? [])).toEqual([9]);
    expect(fs.bytes.has(join(MEDIA, VIDEO_FILE))).toBe(false);
    expect(fs.renames.map(([, to]) => to).sort()).toEqual([
      join(MEDIA, IMAGE_FILE), join(MEDIA, LIBRARY_FILE),
    ]);
    expect(summary.media).toEqual({
      downloaded: 2,
      failed: 1,
      skipped: 0,
      errors: [{ id: "file-vid-2", error: "expired link" }],
      oversized: [],
    });
    expect(JSON.parse(fs.files.get(MANIFEST)!)).toMatchObject({ media: summary.media });
    expect(summary.message).toContain("file-vid-2 (expired link)");
    expect(reporter.reports.some((report) => report.phase === "media")).toBe(true);
  });

  it("keeps existing complete media files and never renames over them", async () => {
    const fs = createMemoryFs();
    fs.bytes.set(join(MEDIA, IMAGE_FILE), new Uint8Array([42]));
    const summary = await runDownload(
      { options: options() },
      { archive: archive(), fs, reporter: createReporter(), now: () => NOW },
    );

    expect(Array.from(fs.bytes.get(join(MEDIA, IMAGE_FILE)) ?? [])).toEqual([42]);
    expect(fs.renames.map(([, to]) => to)).not.toContain(join(MEDIA, IMAGE_FILE));
    expect(summary.media.skipped).toBe(1);
    expect(summary.media.downloaded).toBe(1);
    expect(summary.media.failed).toBe(1);
  });

  it("leaves no final file or part file when a write fails before the rename", async () => {
    const base = createMemoryFs();
    const fs: ArchiveFs & FakeFs = {
      ...base,
      writeBytes(path, bytes) {
        if (path.endsWith(".part")) throw new Error("disk full");
        base.writeBytes(path, bytes);
      },
    };
    const reporter = createReporter();
    const result = await downloadMediaJobs({
      fs,
      archive: createFakeArchive({ media: { [IMAGE_PATH]: new Uint8Array([1, 2, 3]) } }),
      reporter,
      outputDir: OUTPUT,
      jobs: extractMediaJobs(imageRecord),
      maxMediaBytes: 16 * 1024 * 1024,
    });

    expect(result).toEqual({
      downloaded: 0,
      failed: 1,
      skipped: 0,
      errors: [{ id: "file-img-1", error: "disk full" }],
      oversized: [],
    });
    expect(fs.bytes.size).toBe(0);
    expect(fs.renames).toEqual([]);
  });

  it("caps concurrent downloads at four", async () => {
    let inFlight = 0;
    let peak = 0;
    const many = {
      parts: Array.from({ length: 8 }, (_, index) => ({
        asset_pointer: "file-service://file-" + index,
      })),
    };
    const fs = createMemoryFs();
    const result = await downloadMediaJobs({
      fs,
      archive: createFakeArchive({
        mediaHandler: async () => {
          inFlight++;
          peak = Math.max(peak, inFlight);
          await Promise.resolve();
          inFlight--;
          return new Uint8Array([7]);
        },
      }),
      reporter: createReporter(),
      outputDir: OUTPUT,
      jobs: extractMediaJobs(many),
      maxMediaBytes: 16 * 1024 * 1024,
    });

    expect(result.downloaded).toBe(8);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(4);
  });

  it("skips all media work with --no-media", async () => {
    const fs = createMemoryFs();
    const reporter = createReporter();
    const summary = await runDownload(
      { options: options(true) },
      { archive: archive(), fs, reporter, now: () => NOW },
    );

    expect(parseArgs(["download", "--no-media"])).toMatchObject({
      options: { noMedia: true },
    });
    expect(summary.media).toEqual({ downloaded: 0, failed: 0, skipped: 0, errors: [], oversized: [] });
    expect(fs.bytes.size).toBe(0);
    expect(reporter.reports.find((report) => report.phase === "media")?.note).toBe("disabled");
    expect(JSON.parse(fs.files.get(MANIFEST)!)).toMatchObject({ media: summary.media });
  });
});

describe("native attachment publication", () => {
  it("matches the reference for failures, skipped files and large binary input", ({ onTestFinished }) => {
    const dir = mkdtempSync(join(tmpdir(), "attachments-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const disk = createNodeArchiveFs(), memory = createMemoryFs();
    const target = join(dir, IMAGE_FILE);
    writeFileSync(target + ".part", "foreign stage");
    const check = (bytes: Uint8Array, limit: number) => {
      const save = (fs: ArchiveFs) => {
        try { return fs.saveAttachment(dir, IMAGE_FILE, bytes, limit); }
        catch (error) { return error instanceof Error ? error.message : String(error); }
      };
      expect(save(disk)).toEqual(save(memory));
    };
    check(Buffer.alloc(0), 0);
    check(Buffer.from('{"status":"error","error_type":"expired"}'), 10);
    check(Buffer.from("\ufeff" + JSON.stringify({ status: "error", error_code: "missing", detail: "😀".repeat(100) })), 0);
    check(Buffer.from("limit"), 4);
    expect(readdirSync(dir)).toEqual([IMAGE_FILE + ".part"]);
    const bytes = Buffer.alloc(17 * 1024 * 1024, 0xff);
    bytes[0] = 0;
    bytes[bytes.length - 1] = 1;
    check(bytes, 16 * 1024 * 1024);
    expect(readdirSync(dir)).toEqual([IMAGE_FILE + ".part"]);
    check(bytes, 0);
    check(Buffer.from("replacement"), 0);
    expect(statSync(target).mode & 0o777).toBe(0o600 & ~process.umask());
    expect(readFileSync(target).equals(bytes)).toBe(true);
    expect(readFileSync(target + ".part", "utf8")).toBe("foreign stage");
    expect(readdirSync(dir).sort()).toEqual([IMAGE_FILE, IMAGE_FILE + ".part"]);
  });

  it("keeps four slots busy while preserving error order and response bytes", async ({ onTestFinished }) => {
    const root = mkdtempSync(join(tmpdir(), "media-batch-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const ids = ["z", "😀", "a", "b", "\ue000", "c", "d", "e"];
    const jobs = ids.map(id => ({ id, filename: sanitizeMediaFilename(id), path: id }));
    const gate = Promise.withResolvers<void>();
    const large = Buffer.alloc(17 * 1024 * 1024, 0xab);
    let active = 0, peak = 0;
    const reporter = createReporter();
    const result = await downloadMediaJobs({
      fs: createNodeArchiveFs(), outputDir: root, maxMediaBytes: 0, jobs, reporter,
      archive: createFakeArchive({ mediaHandler: async id => {
        active++;
        peak = Math.max(peak, active);
        try {
          await Promise.resolve();
          if (id === "z") await gate.promise;
          if (id === "e") gate.resolve();
          if (id === "😀" || id === "\ue000" || id === "z") throw new Error("missing " + id);
          return id === "c" ? large : Buffer.from(id + "\n\0");
        } finally { active--; }
      } }),
    });
    expect(peak).toBe(4);
    expect(result.errors.map(error => error.id)).toEqual(["z", "😀", "\ue000"]);
    expect(result.downloaded).toBe(5);
    expect(reporter.reports.map(report => report.done)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    for (const id of ["a", "b", "c", "d", "e"]) {
      const saved = readFileSync(join(root, MEDIA_DIRECTORY, sanitizeMediaFilename(id)));
      expect(saved.equals(id === "c" ? large : Buffer.from(id + "\n\0"))).toBe(true);
    }
  });

  it("leaves cancelled bodies unpublished and can resume them", async ({ onTestFinished }) => {
    const root = mkdtempSync(join(tmpdir(), "media-stop-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const controller = new AbortController();
    const deps = {
      outputDir: root, reporter: createReporter(), fs: createNodeArchiveFs(),
      maxMediaBytes: 0, jobs: extractMediaJobs(imageRecord),
    };
    const stopped = await downloadMediaJobs({
      ...deps, signal: controller.signal,
      archive: createFakeArchive({ mediaHandler: async () => {
        controller.abort();
        return Buffer.from("cancelled");
      } }),
    });
    expect(stopped).toEqual({ downloaded: 0, skipped: 0, failed: 0, errors: [], oversized: [] });
    expect(readdirSync(join(root, MEDIA_DIRECTORY))).toEqual([]);
    expect((await downloadMediaJobs({ ...deps, archive: archive() })).downloaded).toBe(1);
  });

  it("rejects truncated body frames without publishing partial bytes", ({ onTestFinished }) => {
    const root = mkdtempSync(join(tmpdir(), "media-short-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const checkout = join(import.meta.dirname, "../..");
    const plan = JSON.stringify([{ id: "img", filename: IMAGE_FILE }]);
    const header = JSON.stringify({ index: 0, length: 10, error: null });
    const result = spawnSync(join(checkout, "xsh/run"), [join(checkout, "chatgpt/batch-media.xsh"), root, "0"], {
      encoding: "utf8", input: plan + "\n" + header + "\nshort",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Incomplete attachment body");
    expect(readdirSync(root)).toEqual([]);
  });

  it("matches a full run and resume on disk against the in-memory archive", async ({ onTestFinished }) => {
    const root = mkdtempSync(join(tmpdir(), "attachments-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const disk = createNodeArchiveFs(), memory = createMemoryFs();
    const run = (fs: ArchiveFs, maxMediaBytes: number) => runDownload(
      { options: { ...options(), outRoot: root, maxMediaBytes } },
      { archive: archive(), fs, reporter: createReporter(), now: () => NOW },
    );
    for (const limit of [2, 3, 0]) {
      const actual = await run(disk, limit);
      expect(actual).toEqual(await run(memory, limit));
      expect(readFileSync(actual.manifestPath, "utf8")).toEqual(memory.files.get(actual.manifestPath));
      for (const [path, bytes] of memory.bytes) expect(readFileSync(path).equals(bytes)).toBe(true);
    }
  });
});
