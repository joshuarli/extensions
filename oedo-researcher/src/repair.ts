import { renameSync, rmSync, writeFileSync } from "node:fs";
import { InstagramRequestFailure, MediaTooLarge, type InstagramClient } from "../../instagram-client-core/src/index.ts";
import { writeAtomic, type ResearchStore } from "./store.ts";
import type { ImageRef, ResearchPost } from "./types.ts";

export interface RepairOptions {
  readonly maxBytes: number;
  readonly maxImagesPerPost: number;
  readonly limit: number;
}

export interface RepairDeps {
  readonly client: InstagramClient;
  readonly store: ResearchStore;
  readonly signal: AbortSignal;
  readonly report: (message: string) => void;
  readonly pause: (signal: AbortSignal) => Promise<void>;
}

export interface RepairFailure {
  readonly shortcode: string;
  readonly message: string;
}

export interface RepairReport {
  readonly checked: number;
  readonly downloaded: number;
  readonly refreshed: number;
  readonly failed: number;
  readonly failures: readonly RepairFailure[];
  readonly remaining: number;
}

type FetchResult =
  | { readonly status: "downloaded" }
  | { readonly status: "skipped" }
  | { readonly status: "failed"; readonly message: string };

const MAX_REPORTED_FAILURES = 100;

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
): Promise<FetchResult> {
  const temporary = path + ".part";
  try {
    const bytes = await deps.client.mediaBytes(url, deps.signal, maxBytes);
    if (bytes.length === 0) throw new Error("empty response body");
    writeFileSync(temporary, bytes);
    renameSync(temporary, path);
    return { status: "downloaded" };
  } catch (error) {
    rmSync(temporary, { force: true });
    if (error instanceof MediaTooLarge) return { status: "skipped" };
    if (error instanceof InstagramRequestFailure && error.kind === "stopped") throw error;
    return { status: "failed", message: error instanceof Error ? error.message : String(error) };
  }
}

export async function repairMedia(options: RepairOptions, deps: RepairDeps): Promise<RepairReport> {
  const posts = await deps.store.loadPosts();
  const updates = new Map<string, ResearchPost>();
  const failures: RepairFailure[] = [];
  let checked = 0;
  let downloaded = 0;
  let refreshed = 0;
  let failed = 0;

  function recordFailure(shortcode: string, message: string): void {
    failed++;
    if (failures.length < MAX_REPORTED_FAILURES) failures.push({ shortcode, message });
  }

  for (const post of posts) {
    if (deps.signal.aborted) throw new InstagramRequestFailure("stopped", "Stopped by user.", "media.repair");
    if (options.limit > 0 && checked >= options.limit) break;
    checked++;
    const missing = missingIndexes(deps.store, post, options.maxImagesPerPost);
    if (missing.length === 0) continue;

    const stillMissing: number[] = [];
    for (const index of missing) {
      if (downloaded + failed > 0) await deps.pause(deps.signal);
      const ref = post.images[index];
      if (ref === undefined) continue;
      const result = await fetchToPath(deps, ref.url, deps.store.imagePath(post.shortcode, index), options.maxBytes);
      if (result.status === "downloaded") downloaded++;
      else if (result.status === "failed") stillMissing.push(index);
    }

    if (stillMissing.length === 0) continue;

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
      for (let count = 0; count < stillMissing.length; count++) {
        recordFailure(post.shortcode, error instanceof Error ? error.message : String(error));
      }
      continue;
    }
    if (fresh.length === 0) {
      for (let count = 0; count < stillMissing.length; count++) {
        recordFailure(post.shortcode, "post page exposed no still photos");
      }
      continue;
    }

    updates.set(post.shortcode, { ...post, images: fresh, postType: fresh.length > 1 ? "carousel" : "photo" });
    refreshed++;
    for (let index = 0; index < Math.min(fresh.length, options.maxImagesPerPost); index++) {
      if (deps.signal.aborted) throw new InstagramRequestFailure("stopped", "Stopped by user.", "media.repair");
      if (deps.store.isDownloaded(deps.store.imagePath(post.shortcode, index))) continue;
      await deps.pause(deps.signal);
      const result = await fetchToPath(deps, fresh[index]!.url, deps.store.imagePath(post.shortcode, index), options.maxBytes);
      if (result.status === "downloaded") downloaded++;
      else if (result.status === "failed") recordFailure(post.shortcode, result.message);
    }
  }

  if (updates.size > 0) {
    const text = posts.map((post) => JSON.stringify(updates.get(post.shortcode) ?? post)).join("\n") + "\n";
    writeAtomic(deps.store.postsPath, text);
  }

  const remaining = (await deps.store.loadPosts())
    .filter((post) => missingIndexes(deps.store, post, options.maxImagesPerPost).length > 0).length;
  return { checked, downloaded, refreshed, failed, failures, remaining };
}
