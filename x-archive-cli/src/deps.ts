import type { Credentials } from "../../x-archive-core/src/capture.ts";
import type { ArchiveDeps } from "../../x-archive-core/src/collector.ts";
import { cookieSession, type XSession } from "../../lib/x-session.ts";

export { readBrowserSession, cookieSession, type XSession } from "../../lib/x-session.ts";
export * from "../../x-client-core/src/credentials.ts";

export function buildDeps(session: XSession, credentials: Credentials): ArchiveDeps {
  return {
    credentials: async () => credentials,
    currentUserId: async () => session.userId,
    session: async () => cookieSession(session),
  };
}
