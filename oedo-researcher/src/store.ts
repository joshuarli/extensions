import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Schema } from "effect";
import { decodeRecord, ResearchPostSchema, ResearchStateSchema, VendorSchema } from "./schema.ts";
import type { ResearchPost, ResearchState, Vendor } from "./types.ts";

export const DEFAULT_MEDIA_DIRECTORY = "photos";

function readJsonl<T>(path: string, schema: Schema.Schema<T>): T[] {
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, "utf8").split("\n");
  if (lines[lines.length - 1] !== "") lines.pop();
  const records: T[] = [];
  for (const line of lines) {
    if (line.trim() === "") continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      throw new Error("Unreadable JSONL record in " + path + ".");
    }
    records.push(decodeRecord(schema, value, path));
  }
  return records;
}

export function writeAtomic(path: string, text: string): void {
  const temporary = path + ".tmp";
  const descriptor = openSync(temporary, "w");
  try {
    writeFileSync(descriptor, text);
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
  try {
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

export class ResearchStore {
  readonly root: string;
  readonly mediaDirectory: string;

  constructor(root: string, mediaDirectory = DEFAULT_MEDIA_DIRECTORY) {
    this.root = root;
    this.mediaDirectory = join(root, mediaDirectory);
  }

  get postsPath(): string {
    return join(this.root, "posts.jsonl");
  }

  get vendorsPath(): string {
    return join(this.root, "vendors.jsonl");
  }

  get statePath(): string {
    return join(this.root, "state.json");
  }

  get jobPath(): string {
    return join(this.root, "job.json");
  }

  get lockPath(): string {
    return join(this.root, "run.lock");
  }

  acquireLock(): () => void {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const descriptor = openSync(this.lockPath, "wx");
        try {
          writeFileSync(descriptor, String(process.pid));
          fsyncSync(descriptor);
        } finally {
          closeSync(descriptor);
        }
        return () => { rmSync(this.lockPath, { force: true }); };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const owner = Number(readFileSync(this.lockPath, "utf8").trim());
        let alive = false;
        if (Number.isInteger(owner) && owner > 0) {
          try {
            process.kill(owner, 0);
            alive = true;
          } catch {
            alive = false;
          }
        }
        if (alive) throw new Error("Another oedo research run is active (pid " + owner + ").");
        rmSync(this.lockPath, { force: true });
      }
    }
    throw new Error("Could not acquire the oedo research lock.");
  }

  init(): void {
    mkdirSync(this.root, { recursive: true });
    mkdirSync(this.mediaDirectory, { recursive: true });
  }

  loadPosts(): ResearchPost[] {
    const byShortcode = new Map<string, ResearchPost>();
    for (const post of readJsonl(this.postsPath, ResearchPostSchema)) byShortcode.set(post.shortcode, post);
    return [...byShortcode.values()];
  }

  appendPost(post: ResearchPost): void {
    appendFileSync(this.postsPath, JSON.stringify(post) + "\n");
  }

  loadVendors(): Vendor[] {
    return readJsonl(this.vendorsPath, VendorSchema);
  }

  writeVendors(vendors: readonly Vendor[]): void {
    writeAtomic(this.vendorsPath, vendors.map((vendor) => JSON.stringify(vendor)).join("\n") + (vendors.length > 0 ? "\n" : ""));
  }

  loadState(): ResearchState {
    if (!existsSync(this.statePath)) {
      return { queries: {}, profileQuery: null, posts: 0, images: 0, skippedVideos: 0, vendors: 0 };
    }
    let value: unknown;
    try {
      value = JSON.parse(readFileSync(this.statePath, "utf8"));
    } catch {
      throw new Error("Unreadable research state at " + this.statePath + ".");
    }
    return decodeRecord(ResearchStateSchema, value, this.statePath);
  }

  saveState(state: ResearchState): void {
    writeAtomic(this.statePath, JSON.stringify(state, null, 2) + "\n");
  }

  imagePath(shortcode: string, index: number): string {
    return join(this.mediaDirectory, index === 0 ? shortcode + ".jpg" : shortcode + "_" + (index + 1) + ".jpg");
  }

  isDownloaded(path: string): boolean {
    if (!existsSync(path)) return false;
    try {
      return statSync(path).size > 0;
    } catch {
      return false;
    }
  }

  exists(path: string): boolean {
    return existsSync(path);
  }
}
