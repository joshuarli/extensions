import { Schema } from "effect";

const Variant = Schema.Struct({ url: Schema.String, width: Schema.Number, height: Schema.Number });
const Connection = Schema.Struct({
  data: Schema.Struct({
    xdt_api__v1__feed__user_timeline_graphql_connection: Schema.Struct({
      edges: Schema.Array(Schema.Struct({ node: Schema.Unknown })),
      page_info: Schema.Struct({ end_cursor: Schema.NullOr(Schema.String), has_next_page: Schema.Boolean }),
    }),
  }),
});

export class AcquisitionFailure extends Error {
  override readonly name = "AcquisitionFailure";
}

type VariantValue = Schema.Schema.Type<typeof Variant>;
type Media = VariantValue & { kind: "image" | "video" };
type Post = { shortid: string; username: string | null; media: Media[] };
type Track = { url: string; width: number; height: number; bandwidth: number };

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new AcquisitionFailure("unrecognized response object");
  return value as Record<string, unknown>;
}

function media(value: unknown): Media {
  const item = object(value);
  const kind = item["media_type"] === 1 ? "image" : item["media_type"] === 2 ? "video" : null;
  if (!kind) throw new AcquisitionFailure("unrecognized media type");
  const candidates = kind === "video" ? item["video_versions"] : object(item["image_versions2"])["candidates"];
  if (!Array.isArray(candidates)) throw new AcquisitionFailure("missing media variants");
  const variants = candidates.map((candidate) => Schema.decodeUnknownSync(Variant)(candidate));
  const best = variants.filter((variant) => variant.url.startsWith("https://") && variant.width > 0 && variant.height > 0 && !/(?:rsrc\.php|\/null\.(?:jpg|png|gif|webp))(?:$|[?#])/.test(variant.url))
    .sort((a, b) => b.width * b.height - a.width * a.height)[0];
  if (!best) throw new AcquisitionFailure("missing usable media variant");
  return { ...best, kind };
}

export function selectPost(value: unknown): Post {
  const item = object(value);
  const shortid = item["code"];
  if (typeof shortid !== "string" || !/^[A-Za-z0-9_-]+$/.test(shortid)) throw new AcquisitionFailure("unrecognized post identity");
  const owner = item["user"];
  const rawUsername = owner && typeof owner === "object" && !Array.isArray(owner) ? (owner as Record<string, unknown>)["username"] : null;
  const username = typeof rawUsername === "string" ? rawUsername : null;
  const children = item["carousel_media"];
  if (item["media_type"] === 8 || Array.isArray(children)) {
    if (!Array.isArray(children) || children.length === 0) throw new AcquisitionFailure("empty carousel");
    return { shortid, username, media: children.map(media) };
  }
  return { shortid, username, media: [media(item)] };
}

export function graphQLErrorDetail(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const errors = (value as Record<string, unknown>)["errors"];
  if (!Array.isArray(errors) || !errors.length) return null;
  const details = errors.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return "unrecognized error";
    const error = entry as Record<string, unknown>;
    const raw = typeof error["message"] === "string" ? error["message"] : "unrecognized error";
    const message = /cookie|token|authorization|bearer|password|secret/i.test(raw) ? "sensitive message redacted" : raw.replace(/https?:\/\/\S+/gi, "[redacted]").replace(/[A-Za-z0-9_-]*[0-9_][A-Za-z0-9_-]*/g, "[redacted]").replace(/[A-Za-z]{25,}/g, "[redacted]").replace(/[\r\n|]/g, " ").slice(0, 300);
    const extensions = error["extensions"];
    const nested = extensions && typeof extensions === "object" && !Array.isArray(extensions) ? extensions as Record<string, unknown> : {};
    const code = error["code"] ?? nested["code"];
    const safeCode = typeof code === "number" && Number.isSafeInteger(code) ? String(code) : typeof code === "string" && /^[A-Z_]{1,40}$/.test(code) ? code : "unknown";
    return `${message} (code: ${safeCode})`;
  });
  return `profile GraphQL returned errors: ${details.join("; ")}`;
}

export function parseProfilePage(value: unknown, after: string | null): { posts: Post[]; cursor: string | null; hasNext: boolean } {
  const errors = object(value)["errors"];
  if (errors !== undefined && (!Array.isArray(errors) || errors.length > 0)) throw new AcquisitionFailure(graphQLErrorDetail(value) ?? "profile GraphQL returned errors");
  const connection = Schema.decodeUnknownSync(Connection)(value).data.xdt_api__v1__feed__user_timeline_graphql_connection;
  const { end_cursor: cursor, has_next_page: hasNext } = connection.page_info;
  if (hasNext && (!cursor || cursor === after || !connection.edges.length)) throw new AcquisitionFailure("invalid profile pagination");
  return { posts: connection.edges.map((edge) => selectPost(edge.node)), cursor, hasNext };
}

export function selectTracks(videos: Track[], audios: Track[]): { video: Track; audio: Track } {
  const video = [...videos].sort((a, b) => b.width * b.height - a.width * a.height || b.height - a.height || b.bandwidth - a.bandwidth)[0];
  const audio = [...audios].sort((a, b) => b.bandwidth - a.bandwidth)[0];
  if (!video || !audio) throw new AcquisitionFailure("missing video or audio track");
  return { video, audio };
}

const warningText = /automated behavio[u]?r|automated activity|security challenge|suspicious activity|please wait a few minutes/i;

function warningInJson(value: unknown): boolean {
  const pending: unknown[] = [value];
  let visited = 0;
  while (pending.length) {
    if (++visited > 100_000) throw new AcquisitionFailure("Instagram response is too complex");
    const current = pending.pop();
    if (Array.isArray(current)) { pending.push(...current); continue; }
    if (!current || typeof current !== "object") continue;
    for (const [key, item] of Object.entries(current)) {
      if (key === "caption" || key === "edge_media_to_caption") continue;
      if (key === "status" && item === "fail") return true;
      if (["checkpoint_url", "challenge_url"].includes(key) && typeof item === "string" && item.length > 0) return true;
      if (["checkpoint_required", "challenge_required"].includes(key) && item === true) return true;
      if (["message", "feedback_message", "feedback_title", "error_summary", "error_title"].includes(key) && typeof item === "string" && warningText.test(item)) return true;
      if (item && typeof item === "object") pending.push(item);
    }
  }
  return false;
}

export function assertSafeResponse(value: { status: number; url: string; text: string }): void {
  if (value.status !== 200) throw new AcquisitionFailure(`Instagram HTTP ${value.status}`);
  if (/\/(?:accounts\/login|challenge|checkpoint)(?:\/|\?|$)/i.test(value.url)) throw new AcquisitionFailure("Instagram login or security challenge");
  let warning = false;
  if (/^\s*[\[{]/.test(value.text)) {
    try { warning = warningInJson(JSON.parse(value.text) as unknown); }
    catch (error) { if (error instanceof AcquisitionFailure) throw error; throw new AcquisitionFailure("unrecognized Instagram response"); }
  } else warning = warningText.test(value.text);
  if (warning) throw new AcquisitionFailure("Instagram account warning or security challenge");
}

export class ProfilePagination {
  #after: string | null = null;
  #seen = new Set<string>();
  #finished = false;

  accept(value: unknown): ReturnType<typeof parseProfilePage> {
    if (this.#finished) throw new AcquisitionFailure("profile pagination already finished");
    const page = parseProfilePage(value, this.#after);
    if (page.hasNext) {
      if (!page.cursor || this.#seen.has(page.cursor)) throw new AcquisitionFailure("profile cursor repeated");
      this.#seen.add(page.cursor);
      this.#after = page.cursor;
    } else {
      this.#finished = true;
    }
    return page;
  }
}

export function shortcodeMediaId(value: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new AcquisitionFailure("invalid shortcode");
  const code = value.length > 28 ? value.slice(0, -28) : value;
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let id = 0n;
  for (const char of code) id = id * 64n + BigInt(alphabet.indexOf(char));
  return id.toString();
}

const MediaInfo = Schema.Struct({ items: Schema.Array(Schema.Unknown), status: Schema.String });

export function parseMediaInfo(value: unknown, shortid: string): { post: Post; manifests: Array<string | null>; hasAudio: Array<boolean | null> } {
  const response = Schema.decodeUnknownSync(MediaInfo)(value);
  if (response.status !== "ok" || response.items.length !== 1) throw new AcquisitionFailure("unrecognized media response");
  const raw = object(response.items[0]);
  const post = selectPost(raw);
  if (post.shortid !== shortid) throw new AcquisitionFailure("media identity mismatch");
  const children = Array.isArray(raw["carousel_media"]) ? raw["carousel_media"] : [raw];
  const manifests = children.map((child) => {
    const value = object(child)["video_dash_manifest"];
    return typeof value === "string" && value ? value : null;
  });
  const hasAudio = children.map((child) => {
    const value = object(child)["has_audio"];
    return typeof value === "boolean" ? value : null;
  });
  return { post, manifests, hasAudio };
}
