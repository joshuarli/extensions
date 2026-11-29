import { createHash, randomUUID } from "node:crypto";
import { createReadStream, linkSync, lstatSync, realpathSync, renameSync, unlinkSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ProgressReporter } from "../../lib/progress.ts";
import type { ArchiveDb } from "./archive-db.ts";
import type { ArchiveFs } from "./fs.ts";
import { collectionDir, prepareMediaDirectory } from "./store.ts";

function outside(relativePath: string): boolean {
  return isAbsolute(relativePath) || relativePath === ".." || relativePath.startsWith(".." + sep);
}

function identify(path: string): { inode: string; fingerprint: string; ownership: string; size: number } | undefined {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size === 0n) return;
  const inode = `${stat.dev}:${stat.ino}`;
  const ownership = `${stat.mode}:${stat.uid}:${stat.gid}`;
  return { inode, fingerprint: `${inode}:${stat.size}:${stat.mtimeNs}:${ownership}`, ownership, size: Number(stat.size) };
}

export class MediaStore {
  readonly #root: string;
  readonly #physicalRoot: string;
  readonly #db: ArchiveDb;

  constructor(root: string, db: ArchiveDb) {
    this.#root = resolve(root);
    this.#physicalRoot = realpathSync(this.#root);
    this.#db = db;
  }

  async deduplicate(path: string, signal: AbortSignal): Promise<number> {
    signal.throwIfAborted();
    const key = relative(this.#root, path);
    if (outside(key)) {
      throw new Error("Media path is outside the Instagram archive: " + path);
    }
    const original = identify(path);
    if (original === undefined) return 0;
    if (outside(relative(this.#physicalRoot, realpathSync(path)))) {
      throw new Error("Media path resolves outside the Instagram archive: " + path);
    }

    let digest = this.#db.cachedDigest(key, original.fingerprint);
    if (digest === undefined) {
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(path, { signal, highWaterMark: 1024 * 1024 })) {
        if (!Buffer.isBuffer(chunk)) throw new Error("Expected binary media: " + path);
        hash.update(chunk);
      }
      digest = hash.digest("hex");
    }
    signal.throwIfAborted();
    if (identify(path)?.fingerprint !== original.fingerprint) throw new Error("Media changed while hashing: " + path);

    for (const match of this.#db.mediaMatches(digest, key)) {
      const candidate = join(this.#root, match.path);
      const candidateKey = relative(this.#root, candidate);
      if (candidateKey !== match.path || outside(candidateKey)) continue;
      const peer = identify(candidate);
      if (peer === undefined || peer.fingerprint !== match.fingerprint || peer.ownership !== original.ownership) continue;
      if (outside(relative(this.#physicalRoot, realpathSync(candidate)))) continue;
      if (peer.inode === original.inode) break;
      const temporary = path + ".dedup-" + randomUUID() + ".part";
      try {
        linkSync(candidate, temporary);
      } catch (error) {
        if (error instanceof Error && "code" in error && ["EXDEV", "ENOTSUP", "EOPNOTSUPP"].includes(String(error.code))) continue;
        throw error;
      }
      try {
        if (identify(temporary)?.fingerprint !== peer.fingerprint || identify(path)?.fingerprint !== original.fingerprint) {
          throw new Error("Media changed before deduplication: " + path);
        }
        renameSync(temporary, path);
      } catch (error) {
        unlinkSync(temporary);
        throw error;
      }
      this.#db.indexMedia(key, digest, peer.fingerprint);
      return original.size;
    }
    this.#db.indexMedia(key, digest, original.fingerprint);
    return 0;
  }
}

export async function compactMedia(
  fs: ArchiveFs,
  db: ArchiveDb,
  root: string,
  mediaDir: string,
  reporter: ProgressReporter,
  signal: AbortSignal,
): Promise<{ files: number; bytes: number }> {
  signal.throwIfAborted();
  const media = new MediaStore(root, db);
  const paths = db.listCollections().flatMap((key) => {
    const dir = prepareMediaDirectory(fs, collectionDir(root, key), mediaDir);
    return fs.listFiles(dir).filter((file) => /\.(?:jpg|mp4)$/iu.test(file)).map((file) => join(dir, file));
  });
  let files = 0;
  let bytes = 0;
  for (const [index, path] of paths.entries()) {
    const saved = await media.deduplicate(path, signal);
    if (saved > 0) {
      files++;
      bytes += saved;
    }
    reporter.update({ phase: "compact", done: index + 1, total: paths.length });
  }
  reporter.finish("compacted " + files + " duplicate media files");
  return { files, bytes };
}
