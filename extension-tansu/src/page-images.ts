import { Effect, Schema } from "effect";
import { fetchCheckedResource, requireResourceUrl, ResourcePolicyError } from "../../lib/resource-fetch.ts";
import type { TansuClient } from "./client.ts";
import { findImages, resolveImageUrl } from "./image-scanner.ts";
import { escapeText } from "./markdown.ts";
import { readBody } from "./read-body.ts";

const MAX_IMAGES = 200,
  MAX_IMAGE_BYTES = 10 * 1024 * 1024,
  MAX_IMAGE_PIXELS = 64_000_000,
  CONCURRENCY = 4,
  FETCH_TIMEOUT_MS = 30_000,
  WEBP_QUALITY = 0.85;

class ImageError extends Schema.TaggedError<ImageError>()("ImageError", {
  message: Schema.String,
  blocked: Schema.Boolean,
}) {}

interface Embed {
  readonly start: number;
  readonly end: number;
  readonly alt: string;
  readonly url: string;
  readonly insideLink: boolean;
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
    blocked = new Set<string>(),
    urls = [...new Set(embeds.map(({ url }) => url))].filter((url) => {
      try {
        requireResourceUrl(new URL(url), pageUrl);
        return true;
      } catch {
        blocked.add(url);
        return false;
      }
    }).slice(0, MAX_IMAGES),
    copied = new Map(
      yield* Effect.forEach(
        urls,
        (url) =>
          fetchImage(url, pageUrl, dependencies).pipe(
            Effect.flatMap((image) => client.uploadImage(image)),
            Effect.catch((error) => {
              if (error instanceof ImageError && error.blocked) blocked.add(url);
              return Effect.succeed(undefined);
            }),
            Effect.map((embed) => [url, embed] as const),
          ),
        { concurrency: CONCURRENCY },
      ),
    );
  let result = "",
    position = 0;
  for (const { start, end, alt, url, insideLink } of embeds) {
    const fallback = blocked.has(url)
      ? insideLink ? escapeText(alt) || "Image" : `[${escapeText(alt) || "Image"}](<${url}>)`
      : `![${alt}](<${url}>)`;
    const prefix = markdown.slice(position, start);
    // Removing an image bang must not turn a preceding literal bang into another image.
    result += (blocked.has(url) && !insideLink
      ? prefix.replace(/(^|[^\\])((?:\\\\)*)!$/u, "$1$2\\!")
      : prefix) + (copied.get(url) ?? fallback);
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
    return [{ start: range.start, end: range.end, alt, url, insideLink: linkedImage !== undefined && range !== linkedImage }];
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

function fetchImage(url: string, pageUrl: string, { fetch, toWebp }: ImageDependencies) {
  return Effect.tryPromise({
    try: async (signal) => {
      const response = await fetchCheckedResource(fetch, url, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]),
        }, (target) => requireResourceUrl(target, pageUrl)),
        type = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
      if (!response.ok || !type.startsWith("image/")) {
        await response.body?.cancel();
        throw new Error("The address did not answer with an image.");
      }
      const image = new Blob([await readBody(response, MAX_IMAGE_BYTES)], { type });
      return type === "image/webp" ? image : await toWebp(image);
    },
    catch: (cause) => new ImageError({ message: cause instanceof Error ? cause.message : String(cause), blocked: cause instanceof ResourcePolicyError }),
  });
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
