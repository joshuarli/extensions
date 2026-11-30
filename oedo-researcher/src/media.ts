import { renameSync, rmSync, writeFileSync } from "node:fs";
import { InstagramRequestFailure, MediaTooLarge, type InstagramClient } from "../../instagram-client-core/src/index.ts";
import type { ResearchStore } from "./store.ts";
import type { ResearchPost } from "./types.ts";

export interface DownloadSummary {
  readonly downloaded: number;
  readonly skipped: number;
  readonly failed: number;
}

export interface DownloadDeps {
  readonly client: InstagramClient;
  readonly store: ResearchStore;
  readonly signal: AbortSignal;
  readonly maxBytes: number;
  readonly maxImagesPerPost: number;
  readonly onImage: (count: number) => void;
}

export async function downloadPostImages(post: ResearchPost, deps: DownloadDeps): Promise<DownloadSummary> {
  const { client, store, signal, maxBytes, maxImagesPerPost, onImage } = deps;
  let downloaded = 0;
  let skipped = 0;
  let failed = 0;
  const images = post.images.slice(0, maxImagesPerPost);

  for (let index = 0; index < images.length; index++) {
    if (signal.aborted) throw new InstagramRequestFailure("stopped", "Stopped by user.", "media.download");
    const path = store.imagePath(post.shortcode, index);
    if (store.isDownloaded(path)) {
      skipped++;
      continue;
    }
    const temporary = path + ".part";
    try {
      const bytes = await client.mediaBytes(images[index]!.url, signal, maxBytes);
      if (bytes.length === 0) throw new Error("empty response body");
      writeFileSync(temporary, bytes);
      renameSync(temporary, path);
      downloaded++;
      onImage(downloaded);
    } catch (error) {
      rmSync(temporary, { force: true });
      if (error instanceof MediaTooLarge) {
        skipped++;
      } else if (error instanceof InstagramRequestFailure) {
        if (error.kind !== "stopped") throw error;
        throw error;
      } else {
        failed++;
      }
    }
  }
  return { downloaded, skipped, failed };
}
