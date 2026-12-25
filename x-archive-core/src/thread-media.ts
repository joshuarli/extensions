import type { RawBookmark } from "./parser.ts";

const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAX_BYTES = 8 * 1024 * 1024;

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function text(value: unknown): string {
  return typeof value === "string" && value.length > 0 ? value : "";
}

function mediaUrls(post: RawBookmark): string[] {
  const urls: string[] = [];
  for (const media of Array.isArray(post.media) ? post.media : []) {
    const url = text(record(media)["url"]);
    if (url) urls.push(url);
  }
  const author = record(post.author);
  const avatar = text(author["profile_image_url"]);
  if (avatar) urls.push(avatar.replace(/_normal(\.[A-Za-z0-9]+)$/u, "_400x400$1"));
  const quoted = post.quoted_tweet;
  if (quoted && typeof quoted === "object" && !Array.isArray(quoted)) {
    const quotedPost = quoted as RawBookmark;
    if (quotedPost.status === "available") urls.push(...mediaUrls(quotedPost));
  }
  return urls;
}

function mimeFromUrl(url: string, contentType: string | null): string {
  if (contentType?.startsWith("image/")) return contentType.split(";")[0] ?? contentType;
  const match = /\.([a-z0-9]{2,5})(?:$|\?)/iu.exec(url);
  const ext = match?.[1]?.toLowerCase();
  if (ext === "png") return "image/png";
  if (ext === "webp") return "image/webp";
  if (ext === "gif") return "image/gif";
  return "image/jpeg";
}

export async function embedThreadImages(
  posts: readonly RawBookmark[],
  fetchImpl: typeof fetch = fetch,
): Promise<Map<string, string>> {
  const unique = [...new Set(posts.flatMap((post) => mediaUrls(post)))];
  const embedded = new Map<string, string>();
  for (const url of unique) {
    try {
      const response = await fetchImpl(url, {
        headers: { "User-Agent": BROWSER_UA, Accept: "image/*,*/*;q=0.8" },
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) continue;
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_BYTES) continue;
      const mime = mimeFromUrl(url, response.headers.get("content-type"));
      let binary = "";
      for (const byte of bytes) binary += String.fromCharCode(byte);
      embedded.set(url, `data:${mime};base64,${btoa(binary)}`);
    } catch {
      // Missing images stay as remote links in the archive.
    }
  }
  return embedded;
}