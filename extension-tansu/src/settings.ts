import { Schema } from "effect";
import { isLoopback, TansuConnectionSchema, type TansuConnection } from "../../tansu-core/src/connection.ts";

export { parseConnection, type TansuConnection } from "../../tansu-core/src/connection.ts";

const storageKey = "tansu/connection",
  sourcesKey = "tansu/sources",
  SourceNamesSchema = Schema.Array(Schema.String);

/** The optional host permission a server needs, or undefined when the manifest already grants it. */
export function permissionPattern(connection: TansuConnection): string | undefined {
  const url = new URL(connection.origin);
  return isLoopback(url) && url.protocol === "http:" ? undefined : `https://${url.hostname}/*`;
}

export async function readTansuConnection(): Promise<TansuConnection | undefined> {
  const stored: unknown = (await chrome.storage.local.get(storageKey))[storageKey];
  return stored === undefined ? undefined : Schema.decodeUnknownSync(TansuConnectionSchema)(stored);
}

export async function saveTansuConnection(connection: TansuConnection): Promise<void> {
  await chrome.storage.local.set({ [storageKey]: connection });
}

export async function forgetTansuConnection(): Promise<void> {
  await chrome.storage.local.remove(storageKey);
}

export const everySite = { origins: ["https://*/*"] };

export const hasEverySiteAccess = (): Promise<boolean> => chrome.permissions.contains(everySite);

export async function readEnabledSources(): Promise<readonly string[]> {
  const stored: unknown = (await chrome.storage.local.get(sourcesKey))[sourcesKey];
  return stored === undefined ? [] : Schema.decodeUnknownSync(SourceNamesSchema)(stored);
}

export async function setSourceEnabled(name: string, enabled: boolean): Promise<void> {
  const others = (await readEnabledSources()).filter((other) => other !== name);
  await chrome.storage.local.set({ [sourcesKey]: enabled ? [...others, name] : others });
}
