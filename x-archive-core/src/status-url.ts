const STATUS_PATH = /^(?:i\/web|[^/]+)\/status\/(\d+)$/u;

export function parseStatusTweetId(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.origin !== "https://x.com" && parsed.origin !== "https://twitter.com") return null;
  const match = STATUS_PATH.exec(parsed.pathname.replace(/^\/+/u, ""));
  return match?.[1] ?? null;
}