/** URL-level local-network admission for resource copies, not a DNS/rebinding or proxy guarantee. */
export class ResourcePolicyError extends Error {}

function privateIpv4(a: number, b: number): boolean {
  return a === 0 || a === 10 || a === 127 ||
    (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

function localHost(hostname: string): boolean {
  const host = hostname.replace(/\.$/u, "");
  if (host === "localhost" || host.endsWith(".localhost") ||
      host.endsWith(".local") || host.endsWith(".home.arpa")) return true;
  // WHATWG URL normalizes decimal, hex and abbreviated IPv4 literals first.
  if (/^\d+\.\d+\.\d+\.\d+$/u.test(host)) {
    const [a = 0, b = 0] = host.split(".").map(Number);
    return privateIpv4(a, b);
  }
  // A single-label DNS name may resolve through a local search suffix.
  if (!host.startsWith("[")) return !host.includes(".");
  const ip = host.slice(1, -1);
  // Includes unspecified, loopback and the deprecated IPv4-compatible ::/96 block.
  if (ip.startsWith("::") && ip.slice(2).split(":").length <= 2) return true;
  const first = Number.parseInt(ip.split(":")[0] ?? "", 16);
  // Unique-local, link-local and deprecated site-local IPv6.
  if ((first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xffc0) === 0xfec0) return true;
  if (ip.startsWith("::ffff:")) {
    const high = Number.parseInt(ip.slice("::ffff:".length).split(":")[0] ?? "", 16);
    return privateIpv4(high >> 8, high & 255);
  }
  return false;
}

function parseUrl(address: string, base?: URL): URL | null {
  try {
    return new URL(address, base);
  } catch {
    return null;
  }
}

export function requireResourceUrl(address: URL, pageUrl?: string): void {
  if (address.protocol !== "http:" && address.protocol !== "https:") {
    throw new ResourcePolicyError("Only HTTP(S) resources can be copied.");
  }
  if (!localHost(address.hostname)) return;
  const page = pageUrl === undefined ? null : parseUrl(pageUrl);
  if (page && (page.protocol === "http:" || page.protocol === "https:") && page.origin === address.origin) return;
  throw new ResourcePolicyError(`Cross-origin local resource refused: ${address.href}`);
}

const redirectStatuses = new Set([301, 302, 303, 307, 308]);
const maxRedirects = 5;

/**
 * GET resources only. Check every readable Location before requesting it. Browsers hide
 * manual redirect destinations; an opaque redirect cannot safely be followed.
 */
export async function fetchCheckedResource(
  fetcher: typeof fetch,
  address: string,
  init: RequestInit | undefined,
  requireUrl: (url: URL) => void,
): Promise<Response> {
  let url = parseUrl(address);
  if (!url) throw new ResourcePolicyError("Invalid resource URL.");
  for (let hops = 0; ; hops++) {
    requireUrl(url);
    const response = await fetcher(url.href, { ...init, redirect: "manual" });
    if (response.type === "opaqueredirect") {
      throw new ResourcePolicyError("Opaque resource redirect refused.");
    }
    if (response.url) {
      try {
        requireUrl(new URL(response.url));
      } catch (error) {
        await response.body?.cancel().catch(() => undefined);
        throw error;
      }
    }
    if (!redirectStatuses.has(response.status)) return response;
    const location = response.headers.get("location");
    await response.body?.cancel().catch(() => undefined);
    if (!location || hops >= maxRedirects) throw new ResourcePolicyError("Invalid or excessive resource redirects.");
    const next = parseUrl(location, url);
    if (!next) throw new ResourcePolicyError("Invalid resource redirect URL.");
    url = next;
  }
}
