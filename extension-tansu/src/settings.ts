import { Schema } from "effect";

const storageKey = "tansu/connection",
  sourcesKey = "tansu/sources",
  SourceNamesSchema = Schema.Array(Schema.String),
  TokenSchema = Schema.String.check(Schema.isPattern(/^tansu_[\w-]+$/u)),
  OriginSchema = Schema.String.check(
    Schema.makeFilter((origin) => URL.canParse(origin) && new URL(origin).origin === origin && isSecure(new URL(origin))),
  ),
  TansuConnectionSchema = Schema.Struct({ origin: OriginSchema, token: TokenSchema });

export type TansuConnection = Schema.Schema.Type<typeof TansuConnectionSchema>;

export function parseConnection(server: string, token: string): TansuConnection {
  let url: URL;
  try {
    url = new URL(server.trim());
  } catch {
    throw new Error("Enter the server's full address, such as https://notes.example.com.");
  }
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    throw new Error("Enter only the server's address, without a path or a login.");
  }
  if (!isSecure(url)) {
    throw new Error("The server must use HTTPS unless it runs on this computer.");
  }
  const trimmed = token.trim();
  if (!Schema.is(TokenSchema)(trimmed)) {
    throw new Error("Paste the whole token that tansu client add printed.");
  }
  return { origin: url.origin, token: trimmed };
}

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

function isSecure(url: URL): boolean {
  return url.protocol === "https:" || (url.protocol === "http:" && isLoopback(url));
}

function isLoopback(url: URL): boolean {
  return url.hostname === "127.0.0.1" || url.hostname === "localhost";
}
