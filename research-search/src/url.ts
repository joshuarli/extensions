const authority = /^https?:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::(?:80|443))?(?=[/?#]|$)/i;
const domain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const localSuffix = /\.(?:arpa|corp|home|internal|invalid|lan|local|localhost|onion|test)$/u;
const credentialKey = /^(?:(?:x-amz|x-goog)-.*|access[_-]?token|id[_-]?token|refresh[_-]?token|api[_-]?key|authorization|client[_-]?secret|password|session(?:id)?|sig(?:nature)?|token)$/iu;

function hasCredentialParameter(params: URLSearchParams): boolean {
  return [...params.keys()].some((key) => credentialKey.test(key.trim()));
}

/** Common HTTP(S) provenance boundary for recorded URLs. It never grants permission to fetch. */
export function provenanceUrl(input: string): string | undefined {
  if (/[\s\p{Cc}\p{Cf}\\<>"`]/u.test(input) || /%(?![a-f0-9]{2})/iu.test(input)) return undefined;
  const url = URL.parse(input);
  if (url === null || !["https:", "http:"].includes(url.protocol) || url.username || url.password) return undefined;
  if (hasCredentialParameter(url.searchParams) || hasCredentialParameter(new URLSearchParams(url.hash.slice(1)))) {
    return undefined;
  }
  url.hash = "";
  return url.href;
}

// This is a syntactic candidate check. DNS and redirect checks belong to acquisition.
export function candidateUrl(input: string): string | undefined {
  const match = authority.exec(input);
  const host = match?.[1]?.toLowerCase();
  if (host === undefined || host.length > 253 || !domain.test(host) || localSuffix.test(host)) return undefined;
  const normalized = provenanceUrl(input);
  if (normalized === undefined) return undefined;
  const url = new URL(normalized);
  return url.hostname === host && url.port === "" ? normalized : undefined;
}
