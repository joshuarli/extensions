import { provenanceUrl } from "../../lib/research-provenance.ts";

const authority = /^https?:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::(?:80|443))?(?=[/?#]|$)/i;
const domain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const localSuffix = /\.(?:arpa|corp|home|internal|invalid|lan|local|localhost|onion|test)$/u;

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
