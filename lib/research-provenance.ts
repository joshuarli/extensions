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
