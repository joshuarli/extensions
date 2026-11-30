import { Schema } from "effect";
import type { Author, ImageRef, ResearchPost } from "./types.ts";

export const KEYWORD_INITIAL_QUERY = "PolarisKeywordSearchExplorePageRelayQuery";
export const KEYWORD_PAGINATION_QUERY = "PolarisKeywordSearchExplorePageRelayPaginationQuery";
export const PROFILE_PAGE_QUERY = "PolarisProfilePageContentQuery";
export const SEARCH_CONNECTION_KEY = "xdt_fbsearch__top_serp_graphql";
export const SEARCH_PATH = "/explore/search/keyword/";

const PLACEHOLDER = /(?:rsrc\.php|\/null\.(?:jpg|png|gif|webp))(?:$|[?#])/iu;
const SHORTCODE = /^[A-Za-z0-9_-]+$/u;

const CandidateSchema = Schema.Struct({
  url: Schema.String,
  width: Schema.optional(Schema.Number),
  height: Schema.optional(Schema.Number),
});

const UserSchema = Schema.Struct({
  pk: Schema.String,
  username: Schema.String,
  full_name: Schema.optional(Schema.NullOr(Schema.String)),
  is_verified: Schema.optional(Schema.NullOr(Schema.Boolean)),
});

const SlideSchema = Schema.Struct({
  media_type: Schema.Number,
  image_versions2: Schema.optional(Schema.NullOr(Schema.Struct({ candidates: Schema.Array(CandidateSchema) }))),
});

const ItemSchema = Schema.Struct({
  code: Schema.String,
  media_type: Schema.Number,
  user: UserSchema,
  product_type: Schema.optional(Schema.NullOr(Schema.String)),
  caption: Schema.optional(Schema.NullOr(Schema.Struct({ text: Schema.optional(Schema.String) }))),
  image_versions2: Schema.optional(Schema.NullOr(Schema.Struct({ candidates: Schema.Array(CandidateSchema) }))),
  carousel_media: Schema.optional(Schema.NullOr(Schema.Array(SlideSchema))),
  taken_at: Schema.optional(Schema.NullOr(Schema.Number)),
  like_count: Schema.optional(Schema.NullOr(Schema.Number)),
  comment_count: Schema.optional(Schema.NullOr(Schema.Number)),
});

const SerpSchema = Schema.Struct({
  edges: Schema.Array(Schema.Struct({
    node: Schema.Struct({ items: Schema.optional(Schema.Array(Schema.Unknown)) }),
  })),
  page_info: Schema.optional(Schema.Struct({
    has_next_page: Schema.Boolean,
    end_cursor: Schema.NullOr(Schema.String),
  })),
});

type Candidate = Schema.Schema.Type<typeof CandidateSchema>;
type Item = Schema.Schema.Type<typeof ItemSchema>;

export interface SearchPage {
  readonly posts: readonly ResearchPost[];
  readonly cursor: string | null;
  readonly hasNext: boolean;
  readonly skippedVideos: number;
  readonly unrecognized: number;
  readonly recognized: boolean;
}

function best(candidates: readonly Candidate[]): ImageRef | null {
  let result: ImageRef | null = null;
  let area = -1;
  for (const candidate of candidates) {
    if (!candidate.url.startsWith("https://") || PLACEHOLDER.test(candidate.url)) continue;
    const width = candidate.width ?? 0;
    const height = candidate.height ?? 0;
    if (width * height <= area) continue;
    area = width * height;
    result = { url: candidate.url, width, height };
  }
  return result;
}

function photos(item: Item): ImageRef[] {
  const slides = item.media_type === 8
    ? (item.carousel_media ?? [])
    : [{ media_type: item.media_type, image_versions2: item.image_versions2 }];
  const images: ImageRef[] = [];
  const seen = new Set<string>();
  for (const slide of slides) {
    if (slide.media_type === 2) continue;
    const ref = best(slide.image_versions2?.candidates ?? []);
    if (ref === null || seen.has(ref.url)) continue;
    seen.add(ref.url);
    images.push(ref);
  }
  return images;
}

function tags(text: string, pattern: RegExp): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(pattern)) {
    const value = match[1];
    if (value) found.add(value);
  }
  return [...found];
}

export function extractHashtags(caption: string | null): string[] {
  return caption === null ? [] : tags(caption, /#([A-Za-z0-9_\u3000-\u9fff]+)/gu);
}

export function extractMentions(caption: string | null): string[] {
  return caption === null ? [] : tags(caption, /@([A-Za-z0-9_.]+)/gu);
}

function isVideoPost(item: Item): boolean {
  if (item.media_type === 2) return true;
  if (item.product_type === "clips" || item.product_type === "igtv" || item.product_type === "reel") return true;
  if (item.media_type === 8) {
    const slides = item.carousel_media ?? [];
    return slides.length > 0 && slides.every((slide) => slide.media_type === 2);
  }
  return false;
}

export function parseSearchData(data: Record<string, unknown>, query: string): SearchPage {
  const raw = data[SEARCH_CONNECTION_KEY];
  if (raw === null) {
    return { posts: [], cursor: null, hasNext: false, skippedVideos: 0, unrecognized: 0, recognized: true };
  }
  const decoded = Schema.decodeUnknownOption(SerpSchema)(raw);
  if (decoded._tag === "None") {
    return { posts: [], cursor: null, hasNext: false, skippedVideos: 0, unrecognized: 1, recognized: false };
  }

  const serp = decoded.value;
  const posts: ResearchPost[] = [];
  const seen = new Set<string>();
  let skippedVideos = 0;
  let unrecognized = 0;

  for (const edge of serp.edges) {
    for (const raw of edge.node.items ?? []) {
      const item = Schema.decodeUnknownOption(ItemSchema)(raw);
      if (item._tag === "None") {
        unrecognized++;
        continue;
      }
      const value = item.value;
      if (!SHORTCODE.test(value.code)) {
        unrecognized++;
        continue;
      }
      if (isVideoPost(value)) {
        skippedVideos++;
        continue;
      }
      const images = photos(value);
      if (images.length === 0) {
        skippedVideos++;
        continue;
      }
      if (seen.has(value.code)) continue;
      seen.add(value.code);

      const caption = value.caption?.text ?? null;
      const author: Author = {
        id: value.user.pk,
        username: value.user.username,
        fullName: value.user.full_name ?? null,
        isVerified: value.user.is_verified === true,
      };
      posts.push({
        shortcode: value.code,
        mediaId: typeof raw === "object" && raw !== null && "pk" in raw && typeof raw.pk === "string" ? raw.pk : null,
        author,
        caption,
        hashtags: extractHashtags(caption),
        mentions: extractMentions(caption),
        takenAt: value.taken_at ?? null,
        likeCount: value.like_count ?? 0,
        commentCount: value.comment_count ?? 0,
        postType: images.length > 1 ? "carousel" : "photo",
        images,
        sourceQuery: query,
      });
    }
  }
  const pageInfo = serp.page_info ?? { has_next_page: false, end_cursor: null };
  return {
    posts,
    cursor: pageInfo.end_cursor,
    hasNext: pageInfo.has_next_page && pageInfo.end_cursor !== null,
    skippedVideos,
    unrecognized,
    recognized: true,
  };
}

const UserDetailSchema = Schema.Struct({
  id: Schema.String,
  username: Schema.String,
  full_name: Schema.optional(Schema.NullOr(Schema.String)),
  biography: Schema.optional(Schema.NullOr(Schema.String)),
  external_url: Schema.optional(Schema.NullOr(Schema.String)),
  category: Schema.optional(Schema.NullOr(Schema.String)),
  is_business: Schema.optional(Schema.NullOr(Schema.Boolean)),
  is_professional_account: Schema.optional(Schema.NullOr(Schema.Boolean)),
  is_verified: Schema.optional(Schema.NullOr(Schema.Boolean)),
  follower_count: Schema.optional(Schema.NullOr(Schema.Number)),
  city_name: Schema.optional(Schema.NullOr(Schema.String)),
  address_street: Schema.optional(Schema.NullOr(Schema.String)),
});

export interface ParsedProfile {
  readonly id: string;
  readonly username: string;
  readonly fullName: string | null;
  readonly biography: string | null;
  readonly externalUrl: string | null;
  readonly category: string | null;
  readonly isBusiness: boolean;
  readonly isVerified: boolean;
  readonly followerCount: number;
  readonly city: string | null;
  readonly address: string | null;
}

export function parseProfileData(data: Record<string, unknown>): ParsedProfile | null {
  const decoded = Schema.decodeUnknownOption(UserDetailSchema)(data["user"]);
  if (decoded._tag === "None") return null;
  const user = decoded.value;
  return {
    id: user.id,
    username: user.username,
    fullName: user.full_name ?? null,
    biography: user.biography ?? null,
    externalUrl: user.external_url ?? null,
    category: user.category ?? null,
    isBusiness: user.is_business === true || user.is_professional_account === true,
    isVerified: user.is_verified === true,
    followerCount: user.follower_count ?? 0,
    city: user.city_name ?? null,
    address: user.address_street ?? null,
  };
}

export function searchUrl(query: string): string {
  return "https://www.instagram.com" + SEARCH_PATH + "?" + new URLSearchParams({ q: query }).toString();
}

export function profileUrl(username: string): string {
  return "https://www.instagram.com/" + encodeURIComponent(username) + "/";
}
