import { join } from "node:path";
import type { Credentials, ProfileTarget } from "../../x-archive-core/src/capture.ts";
import type { ArchiveDeps } from "../../x-archive-core/src/collector.ts";
import { cookieSession, type XSession } from "../../lib/x-session.ts";
import { readJsonFile, writeJsonFile, stateDir } from "./state.ts";

export { readBrowserSession, cookieSession, type XSession } from "../../lib/x-session.ts";
export * from "../../x-client-core/src/credentials.ts";

export function buildDeps(session: XSession, credentials: Credentials): ArchiveDeps {
  const bindingPath = join(stateDir(session.userId), "profile-targets.json");
  const readBinding = (): Record<string, ProfileTarget> => {
    const value = readJsonFile(bindingPath);
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, ProfileTarget>
      : {};
  };
  return {
    credentials: async () => credentials,
    currentUserId: async () => session.userId,
    readProfileTarget: async (userId: string) => {
      if (userId !== session.userId) return null;
      const binding = readBinding()["current"];
      return binding ?? null;
    },
    writeProfileTarget: async (userId: string, target: ProfileTarget) => {
      if (userId !== session.userId) return;
      writeJsonFile(bindingPath, { current: target });
    },
    session: async () => cookieSession(session),
  };
}
