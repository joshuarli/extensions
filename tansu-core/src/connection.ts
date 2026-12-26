import { Schema } from "effect";

const TokenSchema = Schema.String.check(Schema.isPattern(/^tansu_[\w-]+$/u)),
  OriginSchema = Schema.String.check(
    Schema.makeFilter((origin) => URL.canParse(origin) && new URL(origin).origin === origin && isSecure(new URL(origin))),
  );

export const TansuConnectionSchema = Schema.Struct({ origin: OriginSchema, token: TokenSchema });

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

function isSecure(url: URL): boolean {
  return url.protocol === "https:" || (url.protocol === "http:" && isLoopback(url));
}

export function isLoopback(url: URL): boolean {
  return url.hostname === "127.0.0.1" || url.hostname === "localhost";
}
