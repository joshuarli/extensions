import { Effect, Schema } from "effect";
import type { TansuClient } from "./client.ts";
import { findImages, resolveImageUrl } from "./image-scanner.ts";

const MAX_IMAGES = 200,
  MAX_IMAGE_BYTES = 10 * 1024 * 1024,
  MAX_IMAGE_PIXELS = 64_000_000,
  CONCURRENCY = 4,
  FETCH_TIMEOUT_MS = 30_000,
  WEBP_QUALITY = 0.85;

class ImageError extends Schema.TaggedError<ImageError>()("ImageError", {
  message: Schema.String,
}) {}

interface Embed {
  readonly start: number;
  readonly end: number;
  readonly alt: string;
  readonly url: string;
}

export interface ImageDependencies {
  readonly fetch: typeof globalThis.fetch;
  readonly toWebp: (image: Blob) => Promise<Blob>;
}

/** Copies the images into the vault. An image that cannot be copied stays a link to its source. */
export const copyPageImages = Effect.fnUntraced(function* (
  client: TansuClient,
  markdown: string,
  pageUrl: string,
  dependencies: ImageDependencies,
) {
  const embeds = findEmbeds(markdown, pageUrl),
    urls = [...new Set(embeds.map(({ url }) => url))].slice(0, MAX_IMAGES),
    copied = new Map(
      yield* Effect.forEach(
        urls,
        (url) =>
          fetchImage(url, dependencies).pipe(
            Effect.flatMap((image) => client.uploadImage(image)),
            Effect.catch(() => Effect.succeed(undefined)),
            Effect.map((embed) => [url, embed] as const),
          ),
        { concurrency: CONCURRENCY },
      ),
    );
  let result = "",
    position = 0;
  for (const { start, end, alt, url } of embeds) {
    result += markdown.slice(position, start) + (copied.get(url) ?? `![${alt}](<${url}>)`);
    position = end;
  }
  return result + markdown.slice(position);
});

function findEmbeds(markdown: string, pageUrl: string): Embed[] {
  return findImages(markdown).flatMap(({ destination, linkedImage, start, end, alt }) => {
    const url = resolveImageUrl(destination, pageUrl);
    if (url === null) return [];
    const linked = linkedImage && resolveImageUrl(linkedImage.destination, pageUrl),
      range = linkedImage && linked && originalImage(linked) === originalImage(url) ? linkedImage : { start, end };
    return [{ start: range.start, end: range.end, alt, url }];
  });
}

/** Substack links each image to a copy that differs only in its CDN prefix. */
function originalImage(url: string): string {
  const { hostname, pathname, href } = new URL(url);
  if (hostname !== "substackcdn.com" || !pathname.startsWith("/image/fetch/")) return href;
  try {
    return new URL(decodeURIComponent(pathname.slice(pathname.lastIndexOf("/") + 1))).href;
  } catch {
    return href;
  }
}

function fetchImage(url: string, { fetch, toWebp }: ImageDependencies) {
  return Effect.tryPromise({
    try: async (signal) => {
      const response = await fetch(url, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]),
        }),
        type = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
      if (!response.ok || !type.startsWith("image/")) {
        await response.body?.cancel();
        throw new Error("The address did not answer with an image.");
      }
      const image = new Blob(await readCapped(response), { type });
      return type === "image/webp" ? image : await toWebp(image);
    },
    catch: (cause) => new ImageError({ message: cause instanceof Error ? cause.message : String(cause) }),
  });
}

async function readCapped(response: Response): Promise<Uint8Array<ArrayBuffer>[]> {
  const chunks: Uint8Array<ArrayBuffer>[] = [],
    reader = response.body?.getReader();
  if (!reader) throw new Error("The image is empty.");
  for (let size = 0; ; ) {
    const { done, value } = await reader.read();
    if (done) return chunks;
    size += value.byteLength;
    if (size > MAX_IMAGE_BYTES) {
      await reader.cancel();
      throw new Error("The image is too large.");
    }
    chunks.push(value);
  }
}

export async function toWebp(image: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(image);
  try {
    if (bitmap.width * bitmap.height > MAX_IMAGE_PIXELS) throw new Error("The image is too large.");
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
    const webp = await canvas.convertToBlob({ type: "image/webp", quality: WEBP_QUALITY });
    if (webp.type !== "image/webp") throw new Error("The image cannot be converted.");
    return webp;
  } finally {
    bitmap.close();
  }
}
