import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MediaJob } from "../src/fs-store.ts";
import { downloadPostsMedia } from "../src/media.ts";

vi.mock("node:child_process", { spy: true });

const job = (filename: string, path: string): MediaJob => ({
  tweet_id: "1", index: 0, kind: "photo", url: path, filename,
});

let server: Server;
let baseUrl: string;
let root: string;
let attempts: Map<string, number>;
let requestHeaders: IncomingHttpHeaders;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "x-archive-media-test-"));
  attempts = new Map();
  server = createServer((request, response) => {
    requestHeaders = request.headers;
    const path = request.url!;
    attempts.set(path, (attempts.get(path) ?? 0) + 1);
    if (path === "/stall") {
      response.writeHead(200, { "content-type": "image/jpeg" });
      response.write(Buffer.alloc(131072, 5));
    } else if (path === "/page") {
      response.writeHead(200, { "content-type": "Text/HTML; charset=utf-8" });
      response.end("x".repeat(1024));
    } else if (path === "/tiny") {
      response.end(Buffer.alloc(511));
    } else if (path === "/retry") {
      if (attempts.get(path) === 3) response.writeHead(302, { location: "/small" });
      else response.writeHead(503);
      response.end();
    } else if (request.url === "/small") {
      const body = Buffer.alloc(1024, 7);
      response.writeHead(200, { "content-type": "image/jpeg", "content-length": String(body.length) });
      response.end(body);
    } else if (request.url === "/declared-large") {
      const body = Buffer.alloc(2048, 7);
      response.writeHead(200, { "content-type": "video/mp4", "content-length": String(body.length) });
      response.end(body);
    } else if (request.url === "/chunked-large") {
      response.writeHead(200, { "content-type": "video/mp4" });
      response.write(Buffer.alloc(1024, 7));
      response.write(Buffer.alloc(1024, 8));
      response.end();
    } else if (request.url === "/slow") {
      const body = Buffer.alloc(1024, 7);
      response.writeHead(200, { "content-type": "image/jpeg", "content-length": String(body.length) });
      setTimeout(() => response.end(body), 300);
    } else if (request.url === "/error") {
      response.writeHead(500, { "content-type": "text/plain" });
      response.end("nope");
    } else {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("test server has no port");
  baseUrl = "http://127.0.0.1:" + address.port;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(root, { recursive: true, force: true });
});

function mediaFiles(): string[] {
  const mediaDir = join(root, "media");
  return existsSync(mediaDir) ? readdirSync(mediaDir) : [];
}

describe("media credentials", () => {
  it("fetches an archived media URL without the X session", async () => {
    const result = await downloadPostsMedia([
      job("a.jpg", baseUrl + "/small"),
    ], { folder: root, maxBytes: 0, signal: new AbortController().signal });
    expect(result.downloaded).toBe(1);
    expect(requestHeaders).not.toHaveProperty("cookie");
    expect(requestHeaders).not.toHaveProperty("authorization");
    expect(requestHeaders).not.toHaveProperty("x-csrf-token");
  });
});

describe("media dedupe", () => {
  it("hardlinks a second download of identical bytes instead of storing a second copy", async () => {
    const result = await downloadPostsMedia([
      job("a.jpg", baseUrl + "/small"),
      job("b.jpg", baseUrl + "/small"),
    ], { folder: root, maxBytes: 0, signal: new AbortController().signal });
    expect(result.downloaded).toBe(2);
    expect(lstatSync(join(root, "media", "a.jpg")).ino).toBe(lstatSync(join(root, "media", "b.jpg")).ino);
    expect(readFileSync(join(root, "media", "a.jpg"))).toEqual(Buffer.alloc(1024, 7));
    expect(readFileSync(join(root, "media", "b.jpg"))).toEqual(Buffer.alloc(1024, 7));
  });
});

describe("media dedupe hardening", () => {
  it("does not link to a peer whose contents changed after indexing", async () => {
    const indexPath = join(root, "media-index.json"), foreign = indexPath + ".tmp.foreign";
    writeFileSync(foreign, "other index writer");
    const first = await downloadPostsMedia([
      job("a.jpg", baseUrl + "/small"),
    ], { folder: root, maxBytes: 0, signal: new AbortController().signal });
    expect(first.downloaded).toBe(1);
    const digest = createHash("sha256").update(Buffer.alloc(1024, 7)).digest("hex");
    expect(readFileSync(indexPath, "utf8")).toBe(JSON.stringify({ bySha256: { [digest]: "a.jpg" } }) + "\n");
    expect(lstatSync(indexPath).mode & 0o777).toBe(0o644 & ~process.umask());
    expect(readFileSync(foreign, "utf8")).toBe("other index writer");
    // Tamper with the indexed peer, then download identical fresh bytes.
    writeFileSync(join(root, "media", "a.jpg"), Buffer.alloc(1024, 9));
    const second = await downloadPostsMedia([
      job("b.jpg", baseUrl + "/small"),
    ], { folder: root, maxBytes: 0, signal: new AbortController().signal });
    expect(second.downloaded).toBe(1);
    expect(readFileSync(join(root, "media", "b.jpg"))).toEqual(Buffer.alloc(1024, 7));
    expect(lstatSync(join(root, "media", "a.jpg")).ino).not.toBe(lstatSync(join(root, "media", "b.jpg")).ino);
  });

  it("ignores index entries with unsafe filenames", async () => {
    const digest = createHash("sha256").update(Buffer.alloc(1024, 7)).digest("hex");
    writeFileSync(join(root, "media-index.json"), JSON.stringify({ bySha256: { [digest]: "../escape.jpg" } }));
    const result = await downloadPostsMedia([
      job("safe.jpg", baseUrl + "/small"),
    ], { folder: root, maxBytes: 0, signal: new AbortController().signal });
    expect(result.downloaded).toBe(1);
    expect(readFileSync(join(root, "media", "safe.jpg"))).toEqual(Buffer.alloc(1024, 7));
  });
});

describe("media size limit", () => {
  it("writes files under the limit and records oversized ones as skipped", async () => {
    const result = await downloadPostsMedia([
      job("small.jpg", baseUrl + "/small"),
      job("large.mp4", baseUrl + "/declared-large"),
    ], { folder: root, maxBytes: 1024, signal: new AbortController().signal });

    expect(result.downloaded).toBe(1);
    expect(result.failed).toEqual([]);
    expect(result.skipped).toEqual([{ filename: "large.mp4", bytes: 2048 }]);
    expect(readFileSync(join(root, "media", "small.jpg"))).toEqual(Buffer.alloc(1024, 7));
    expect(mediaFiles()).toEqual(["small.jpg"]);
  });

  it("discards a streamed download that passes the limit with no content-length", async () => {
    const result = await downloadPostsMedia([
      job("chunked.mp4", baseUrl + "/chunked-large"),
    ], { folder: root, maxBytes: 1024, signal: new AbortController().signal });

    expect(result.downloaded).toBe(0);
    expect(result.failed).toEqual([]);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]!.filename).toBe("chunked.mp4");
    expect(mediaFiles()).toEqual([]);
  });

  it("downloads above the default limit when the limit is disabled", async () => {
    const result = await downloadPostsMedia([
      job("chunked.mp4", baseUrl + "/chunked-large"),
    ], { folder: root, maxBytes: 0, signal: new AbortController().signal });

    expect(result.downloaded).toBe(1);
    expect(result.skipped).toEqual([]);
    expect(mediaFiles()).toEqual(["chunked.mp4"]);
  });

  it("keeps HTTP failures distinct from skipped media", async () => {
    const result = await downloadPostsMedia([
      job("error.jpg", baseUrl + "/error"),
    ], { folder: root, maxBytes: 1024, signal: new AbortController().signal });

    expect(result.downloaded).toBe(0);
    expect(result.skipped).toEqual([]);
    expect(result.failed[0]!.error).toBe("HTTP 500");
    expect(mediaFiles()).toEqual([]);
  });

  it("starts nothing when already interrupted", async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await downloadPostsMedia([
      job("small.jpg", baseUrl + "/small"),
    ], { folder: root, maxBytes: 1024, signal: controller.signal });

    expect(result.stopped).toBe(true);
    expect(result.downloaded).toBe(0);
    expect(result.failed).toEqual([]);
    expect(mediaFiles()).toEqual([]);
  });

  it("discards an in-flight download when interrupted", async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);
    const result = await downloadPostsMedia([
      job("slow.jpg", baseUrl + "/slow"),
    ], { folder: root, maxBytes: 1024, signal: controller.signal });

    expect(result.stopped).toBe(true);
    expect(result.downloaded).toBe(0);
    expect(result.failed).toEqual([]);
    expect(mediaFiles()).toEqual([]);
  });
});

describe("streaming media workers", () => {
  it("cleans staging if the publisher cannot start", async () => {
    vi.mocked(spawn).mockImplementationOnce(() => { throw new Error("cannot start"); });
    await expect(downloadPostsMedia([job("a.jpg", baseUrl + "/small")], {
      folder: root, maxBytes: 0, signal: new AbortController().signal,
    })).rejects.toThrow("cannot start");
    expect(mediaFiles()).toEqual([]);
  });

  it("resumes only missing filenames and reports the pending count before progress", async () => {
    mkdirSync(join(root, "media"));
    const existing = join(root, "media", "existing.jpg");
    writeFileSync(existing, "keep");
    const events: string[] = [];
    const jobs = [job("existing.jpg", baseUrl + "/error"), job("fresh.jpg", baseUrl + "/small")];
    const options = {
      folder: root, maxBytes: 0, signal: new AbortController().signal, resume: true,
      onPlan: (total: number) => events.push("plan " + total),
      onProgress: ({ downloaded }: { downloaded: number }) => events.push("saved " + downloaded),
    };
    expect(await downloadPostsMedia(jobs, options)).toMatchObject({ total: 1, downloaded: 1 });
    expect(await downloadPostsMedia(jobs, options)).toMatchObject({ total: 0, downloaded: 0 });
    expect(events).toEqual(["plan 1", "saved 1", "plan 0"]);
    expect(readFileSync(existing, "utf8")).toBe("keep");
    expect(Object.fromEntries(attempts)).toEqual({ "/small": 1 });
    expect(mediaFiles().sort()).toEqual(["existing.jpg", "fresh.jpg"]);
  });

  it("rejects an unsafe filename before assigning any jobs", async () => {
    await expect(downloadPostsMedia([job("ok", baseUrl + "/small"), job("../other", baseUrl + "/small")], {
      folder: root, maxBytes: 0, signal: new AbortController().signal,
    })).rejects.toThrow("Invalid media filename");
    expect(attempts.size).toBe(0);
    expect(mediaFiles()).toEqual([]);
  });

  it("processes out-of-order completions while the first slot is stalled", async () => {
    const controller = new AbortController();
    const jobs = [job("blocked", baseUrl + "/stall"), ...Array.from({ length: 7 }, (_, i) => job(i + ".jpg", baseUrl + "/small"))];
    const timeout = setTimeout(() => controller.abort(), 4000);
    try {
      const result = await downloadPostsMedia(jobs, {
        folder: root, maxBytes: 0, signal: controller.signal,
        onProgress: progress => { if (progress.downloaded === 7) controller.abort(); },
      });
      expect(result).toMatchObject({ total: 8, downloaded: 7, stopped: true, failed: [] });
      expect(result.downloadedDetails.map(file => file.filename).sort()).toEqual(mediaFiles().sort());
      expect(mediaFiles()).toHaveLength(7);
    } finally { clearTimeout(timeout); }
  });

  it("reuses workers, retries failures three times and follows a redirect", async () => {
    const progress: number[] = [];
    const jobs = ["/retry", "/tiny", "/page", "/error", "/small", "/small", "/small", "/small"];
    const result = await downloadPostsMedia(jobs.map((path, i) => job(i + ".jpg", baseUrl + path)), {
      folder: root, maxBytes: 1024, signal: new AbortController().signal,
      onProgress: p => progress.push(p.downloaded + p.failed + p.skipped),
    });
    expect(progress).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(Object.fromEntries(attempts)).toEqual({ "/retry": 3, "/page": 3, "/tiny": 3, "/error": 3, "/small": 5 });
    expect(result.failed.sort((a, b) => a.filename.localeCompare(b.filename))).toEqual([
      { filename: "1.jpg", error: "suspiciously small body (511 bytes)" },
      { filename: "2.jpg", error: "error page served as Text/HTML; charset=utf-8" },
      { filename: "3.jpg", error: "HTTP 500" },
    ]);
    expect(mediaFiles().sort()).toEqual(["0.jpg", "4.jpg", "5.jpg", "6.jpg", "7.jpg"]);
    const sha256 = createHash("sha256").update(Buffer.alloc(1024, 7)).digest("hex");
    expect(result.downloadedDetails).toContainEqual({ filename: "0.jpg", bytes: 1024, sha256 });
  });

  it("removes partial bytes when interrupted during a stalled body", async () => {
    const controller = new AbortController();
    const run = downloadPostsMedia([job("partial.jpg", baseUrl + "/stall")], {
      folder: root, maxBytes: 0, signal: controller.signal,
    });
    try {
      await expect.poll(() => {
        const dir = mediaFiles().find(name => name.startsWith(".download-"));
        if (!dir) return false;
        const staging = join(root, "media", dir);
        return readdirSync(staging).some(name => lstatSync(join(staging, name)).size > 0);
      }).toBe(true);
    } finally {
      controller.abort();
      expect(await run).toMatchObject({ stopped: true, downloaded: 0, failed: [] });
    }
    expect(mediaFiles()).toEqual([]);
  });
});

describe("native media publication", () => {
  it("rejects a symlink peer and keeps valid entries from a partially corrupt index", async () => {
    const dir = join(root, "media");
    mkdirSync(dir);
    const external = join(root, "outside.jpg");
    const body = Buffer.alloc(1024, 7);
    writeFileSync(external, body);
    symlinkSync(external, join(dir, "link.jpg"));
    const hash = createHash("sha256").update(body).digest("hex");
    const kept = "f".repeat(64);
    const index = join(root, "media-index.json");
    writeFileSync(index, JSON.stringify({ bySha256: {
      [hash]: "link.jpg", [kept]: "kept.jpg", ["0".repeat(64)]: 2, ["1".repeat(64)]: "../bad", invalid: "bad",
    } }));
    const result = await downloadPostsMedia([job("new.jpg", baseUrl + "/small")], {
      folder: root, maxBytes: 0, signal: new AbortController().signal,
    });
    expect(result.downloaded).toBe(1);
    expect(lstatSync(join(dir, "new.jpg")).isFile()).toBe(true);
    expect(lstatSync(join(dir, "new.jpg")).ino).not.toBe(lstatSync(external).ino);
    expect(JSON.parse(readFileSync(index, "utf8"))).toEqual({ bySha256: { [hash]: "new.jpg", [kept]: "kept.jpg" } });
    expect(mediaFiles().sort()).toEqual(["link.jpg", "new.jpg"]);
  });

  it("reports index publication failure while retaining verified bytes", async () => {
    const index = join(root, "media-index.json");
    mkdirSync(index);
    writeFileSync(join(index, "keep"), "existing");
    const result = await downloadPostsMedia([job("new.jpg", baseUrl + "/small")], {
      folder: root, maxBytes: 0, signal: new AbortController().signal,
    });
    expect(result.downloaded).toBe(0);
    expect(result.failed).toEqual([{ filename: "new.jpg", error: expect.any(String) }]);
    expect(readFileSync(join(index, "keep"), "utf8")).toBe("existing");
    expect(readFileSync(join(root, "media", "new.jpg"))).toEqual(Buffer.alloc(1024, 7));
    expect(readdirSync(root).sort()).toEqual(["media", "media-index.json"]);
    expect(mediaFiles()).toEqual(["new.jpg"]);
  });

  it("retains acknowledged files and the digest index when another transfer is stopped", async () => {
    const controller = new AbortController();
    const result = await downloadPostsMedia([job("first.jpg", baseUrl + "/small"), job("later.jpg", baseUrl + "/stall")], {
      folder: root, maxBytes: 0, signal: controller.signal, onProgress: () => controller.abort(),
    });
    expect(result).toMatchObject({ stopped: true, downloaded: 1, failed: [] });
    expect(mediaFiles()).toEqual(["first.jpg"]);
    const hash = createHash("sha256").update(Buffer.alloc(1024, 7)).digest("hex");
    expect(JSON.parse(readFileSync(join(root, "media-index.json"), "utf8"))).toEqual({ bySha256: { [hash]: "first.jpg" } });
  });
});
