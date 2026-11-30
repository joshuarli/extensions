import { Schema } from "effect";
import type { CapturedQuery, ProfileDetails, QueryState, ResearchPost, ResearchState, Vendor } from "./types.ts";

const ImageRefSchema = Schema.Struct({
  url: Schema.String,
  width: Schema.Number,
  height: Schema.Number,
});

const AuthorSchema = Schema.Struct({
  id: Schema.String,
  username: Schema.String,
  fullName: Schema.NullOr(Schema.String),
  isVerified: Schema.Boolean,
});

export const ResearchPostSchema = Schema.Struct({
  shortcode: Schema.String,
  mediaId: Schema.NullOr(Schema.String),
  author: AuthorSchema,
  caption: Schema.NullOr(Schema.String),
  hashtags: Schema.Array(Schema.String),
  mentions: Schema.Array(Schema.String),
  takenAt: Schema.NullOr(Schema.Number),
  likeCount: Schema.Number,
  commentCount: Schema.Number,
  postType: Schema.Union([Schema.Literal("photo"), Schema.Literal("carousel")]),
  images: Schema.Array(ImageRefSchema),
  sourceQuery: Schema.String,
});

const ProfileDetailsSchema = Schema.Struct({
  id: Schema.String,
  username: Schema.String,
  fullName: Schema.NullOr(Schema.String),
  biography: Schema.NullOr(Schema.String),
  externalUrl: Schema.NullOr(Schema.String),
  category: Schema.NullOr(Schema.String),
  isBusiness: Schema.Boolean,
  isVerified: Schema.Boolean,
  followerCount: Schema.Number,
  city: Schema.NullOr(Schema.String),
  address: Schema.NullOr(Schema.String),
});

export const VendorSchema = Schema.Struct({
  username: Schema.String,
  id: Schema.String,
  fullName: Schema.NullOr(Schema.String),
  score: Schema.Number,
  reasons: Schema.Array(Schema.String),
  postCount: Schema.Number,
  totalLikes: Schema.Number,
  sampleCaptions: Schema.Array(Schema.String),
  booths: Schema.Array(Schema.String),
  hashtags: Schema.Array(Schema.String),
  details: Schema.NullOr(ProfileDetailsSchema),
});

const CapturedQuerySchema = Schema.Struct({
  docId: Schema.String,
  friendly: Schema.String,
  variables: Schema.Record(Schema.String, Schema.Unknown),
});

const QueryStateSchema = Schema.Struct({
  cursor: Schema.NullOr(Schema.String),
  pages: Schema.Number,
  done: Schema.Boolean,
});

export const ResearchStateSchema = Schema.Struct({
  queries: Schema.Record(Schema.String, QueryStateSchema),
  profileQuery: Schema.NullOr(CapturedQuerySchema),
  posts: Schema.Number,
  images: Schema.Number,
  skippedVideos: Schema.Number,
  vendors: Schema.Number,
});

export const JobSchema = Schema.Struct({
  state: Schema.Union([Schema.Literal("parked"), Schema.Literal("running")]),
  reason: Schema.String,
  message: Schema.String,
  operation: Schema.String,
  posts: Schema.Number,
  parkedAt: Schema.String,
});

const LegacyJobSchema = Schema.Struct({
  reason: Schema.String,
  message: Schema.String,
  operation: Schema.String,
  posts: Schema.Number,
  parkedAt: Schema.String,
});

export function decodeJob(value: unknown, path: string): import("./types.ts").JobRecord {
  const current = Schema.decodeUnknownOption(JobSchema)(value);
  if (current._tag === "Some") return current.value;
  const legacy = Schema.decodeUnknownOption(LegacyJobSchema)(value);
  if (legacy._tag === "Some") return { ...legacy.value, state: "parked" };
  throw new Error("Unreadable job file at " + path + ".");
}

export function decodeRecord<T>(schema: Schema.Schema<T>, value: unknown, path: string): T {
  const decoded = Schema.decodeUnknownOption(schema)(value);
  if (decoded._tag === "None") throw new Error("Unreadable record in " + path + ".");
  return decoded.value;
}

export type { CapturedQuery, ProfileDetails, QueryState, ResearchPost, ResearchState, Vendor };
