import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

interface DriveObject {
  id: string;
  name: string;
  parent: string;
  mime: string;
  bytes: Buffer;
}

interface Reply {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

const ACCOUNT = "user@example.com";
const SCOPE = "openid email https://www.googleapis.com/auth/drive.file";

/** The part of Google Drive and its token endpoint that gdrive uses, on loopback. */
export class LoopbackDrive {
  readonly objects: DriveObject[] = [];
  /** Accept this many upload chunks, then answer 503. */
  chunkBudget = Number.POSITIVE_INFINITY;
  /** Start offset of every accepted upload chunk. */
  readonly chunks: number[] = [];
  private readonly uploads: DriveObject[] = [];
  private nextId = 0;
  private readonly server = createServer((request, response) => {
    void this.handle(request, response);
  });

  get port(): number {
    return (this.server.address() as AddressInfo).port;
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
  }

  stop(): void {
    this.server.closeAllConnections();
    this.server.close();
  }

  named(suffix: string): DriveObject {
    const [found, ...others] = this.objects.filter((object) => object.name.endsWith(suffix));
    if (found === undefined || others.length > 0) throw new Error(`expected one object named *${suffix}`);
    return found;
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(part as Buffer);
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const reply = this.answer(request, url, Buffer.concat(parts));
    const body = Buffer.isBuffer(reply.body) ? reply.body : Buffer.from(reply.body === undefined ? "" : JSON.stringify(reply.body));
    response.writeHead(reply.status, { ...reply.headers, "content-length": body.length });
    response.end(body);
  }

  private answer(request: IncomingMessage, url: URL, body: Buffer): Reply {
    if (url.pathname === "/token") return token();
    if (request.headers.authorization !== "Bearer loopback-access") return { status: 401, body: {} };
    const id = url.pathname.split("/").at(-1);
    switch (`${request.method} ${url.pathname.startsWith("/upload/") ? "upload" : "files"}`) {
      case "GET files": {
        if (id === "generateIds") return { status: 200, body: { ids: [this.newId()] } };
        if (id === "files") return this.list(url.searchParams.get("q") ?? "");
        const object = this.objects.find((candidate) => candidate.id === id);
        if (object === undefined) return { status: 404, body: {} };
        return { status: 200, body: url.searchParams.get("alt") === "media" ? object.bytes : metadata(object) };
      }
      case "POST files": {
        const object = this.described(body);
        this.objects.push(object);
        return { status: 200, body: { id: object.id } };
      }
      case "POST upload": {
        this.uploads.push(this.described(body));
        const location = `http://127.0.0.1:${this.port}${url.pathname}?uploadType=resumable&upload_id=${this.uploads.length - 1}`;
        return { status: 200, headers: { location } };
      }
      case "PUT upload":
        return this.receive(Number(url.searchParams.get("upload_id")), request.headers["content-range"] ?? "", body);
      default:
        return { status: 404, body: {} };
    }
  }

  private list(query: string): Reply {
    const parent = /'([^']*)' in parents/.exec(query)?.[1];
    const name = /name = '([^']*)'/.exec(query)?.[1];
    const files = this.objects.filter((object) =>
      (parent === undefined || object.parent === parent) && (name === undefined || object.name === name));
    return { status: 200, body: { files: files.map(metadata) } };
  }

  private receive(upload: number, range: string, body: Buffer): Reply {
    const object = this.uploads[upload];
    const [, start, total] = /^bytes (?:(\d+)-\d+|\*)\/(\d+)$/.exec(range) ?? [];
    if (object === undefined || total === undefined) return { status: 400, body: {} };
    if (start !== undefined) {
      if (this.chunkBudget <= 0) return { status: 503, body: {} };
      if (Number(start) !== object.bytes.length) return { status: 400, body: {} };
      this.chunkBudget -= 1;
      this.chunks.push(Number(start));
      object.bytes = Buffer.concat([object.bytes, body]);
    }
    if (object.bytes.length < Number(total)) {
      return { status: 308, headers: object.bytes.length > 0 ? { range: `bytes=0-${object.bytes.length - 1}` } : {} };
    }
    this.objects.push(object);
    return { status: 200 };
  }

  private described(body: Buffer): DriveObject {
    const { id, name, parents, mimeType } = JSON.parse(body.toString()) as {
      id?: string;
      name: string;
      parents?: string[];
      mimeType?: string;
    };
    return {
      id: id ?? this.newId(),
      name,
      parent: parents?.[0] ?? "root",
      mime: mimeType ?? "application/octet-stream",
      bytes: Buffer.alloc(0),
    };
  }

  private newId(): string {
    this.nextId += 1;
    return `object-${this.nextId}`;
  }
}

function metadata(object: DriveObject): Record<string, unknown> {
  const file = object.mime === "application/vnd.google-apps.folder" ? {} : {
    size: String(object.bytes.length),
    sha256Checksum: createHash("sha256").update(object.bytes).digest("hex"),
  };
  return { id: object.id, name: object.name, mimeType: object.mime, parents: [object.parent], trashed: false, ...file };
}

function token(): Reply {
  const claims = { iss: "https://accounts.google.com", aud: "loopback", email: ACCOUNT, email_verified: true };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return {
    status: 200,
    body: {
      access_token: "loopback-access",
      refresh_token: "loopback-refresh",
      expires_in: 3600,
      scope: SCOPE,
      id_token: `header.${payload}.signature`,
    },
  };
}
