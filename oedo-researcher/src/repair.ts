import { renameSync, rmSync, writeFileSync } from "node:fs";
import { InstagramRequestFailure, MediaTooLarge, type InstagramClient } from "../../instagram-client-core/src/index.ts";
import { writeAtomic, type ResearchStore } from "./store.ts";
import type { ImageRef, ResearchPost } from "./types.ts";

export interface RepairOptions {
  readonly maxBytes: number;
  readonly maxImagesPerPost: number;
  readonly limit: number;
  readonly pauseMs: number;
}

export interface RepairDeps {
  readonly client: InstagramClient;
  readonly store: ResearchStore;
  readonly signal: AbortSignal;
  readonly report: (message: string) => void;
  readonly pause: (signal: AbortSignal) => Promise<void>;
}

export interface RepairReport {
  readonly checked: number;
  readonly downloaded: number;
  readonly refreshed: number;
  readonly failed: number;
  readonly remaining: number;
}

function missingIndexes(store: ResearchStore, post: ResearchPost, maxImages: number): number[] {
  const expected = Math.min(post.images.length, maxImages);
  const missing: number[] = [];
  for (let index = 0; index < expected; index++) {
    if (!store.isDownloaded(store.imagePath(post.shortcode, index))) missing.push(index);
  }
  return missing;
}

async function fetchToPath(
  deps: RepairDeps,
  url: string,
  path: string,
  maxBytes: number,
): Promise<"downloaded" | "skipped" | "failed"> {
  const temporary = path + ".part";
  try {
    const bytes = await deps.client.mediaBytes(url, deps.signal, maxBytes);
    if (bytes.length === 0) throw new Error("empty response body");
    writeFileSync(temporary, bytes);
    renameSync(temporary, path);
    return "downloaded";
  } catch (error) {
    rmSync(temporary, { force: true });
    if (error instanceof MediaTooLarge) return "skipped";
    if (error instanceof InstagramRequestFailure) {
      if (error.kind === "stopped") throw error;
      return "failed";
    }
    return "failed";
  }
}

export async function repairMedia(options: RepairOptions, deps: RepairDeps): Promise<RepairReport> {
  const posts = deps.store.loadPosts();
  const updates = new Map<string, ResearchPost>();
  let checked = 0;
  let downloaded = 0;
  let refreshed = 0;
  let failed = 0;

  for (const post of posts) {
    if (deps.signal.aborted) throw new InstagramRequestFailure("stopped", "Stopped by user.", "media.repair");
    if (options.limit > 0 && checked >= options.limit) break;
    checked++;
    const missing = missingIndexes(deps.store, post, options.maxImagesPerPost);
    if (missing.length === 0) continue;

    let remaining = [...missing];
    const stillMissing: number[] = [];
    for (const index of remaining) {
      if (downloaded + failed > 0) await deps.pause(deps.signal);
      const ref = post.images[index];
      if (ref === undefined) continue;
      const result = await fetchToPath(deps, ref.url, deps.store.imagePath(post.shortcode, index), options.maxBytes);
      if (result === "downloaded") downloaded++;
      else if (result === "failed") stillMissing.push(index);
    }
    remaining = stillMissing;

    if (remaining.length === 0) continue;

    deps.report("refreshing media for " + post.shortcode);
    let fresh: ImageRef[];
    try {
      const media = await deps.client.postPage(post.shortcode, deps.signal);
      fresh = media.filter((entry) => entry.kind === "image").map((entry) => ({
        url: entry.url,
        width: entry.width,
        height: entry.height,
      }));
    } catch (error) {
      if (error instanceof InstagramRequestFailure && error.kind === "stopped") throw error;
      failed += remaining.length;
      continue;
    }
    if (fresh.length === 0) {
      failed += remaining.length;
      continue;
    }

    updates.set(post.shortcode, { ...post, images: fresh, postType: fresh.length > 1 ? "carousel" : "photo" });
    refreshed++;
    for (let index = 0; index < Math.min(fresh.length, options.maxImagesPerPost); index++) {
      if (deps.signal.aborted) throw new InstagramRequestFailure("stopped", "Stopped by user.", "media.repair");
      if (deps.store.isDownloaded(deps.store.imagePath(post.shortcode, index))) continue;
      await deps.pause(deps.signal);
      const result = await fetchToPath(deps, fresh[index]!.url, deps.store.imagePath(post.shortcode, index), options.maxBytes);
      if (result === "downloaded") downloaded++;
      else if (result === "failed") failed++;
    }
  }

  if (updates.size > 0) {
    const text = posts.map((post) => JSON.stringify(updates.get(post.shortcode) ?? post)).join("\n") + "\n";
    writeAtomic(deps.store.postsPath, text);
  }

  const remaining = deps.store.loadPosts()
    .filter((post) => missingIndexes(deps.store, post, options.maxImagesPerPost).length > 0).length;
  return { checked, downloaded, refreshed, failed, remaining };
}
