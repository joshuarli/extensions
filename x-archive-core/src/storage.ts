import { Schema } from "effect";
import { type ProfileInfo } from "./parser.ts";
import type { ProfileOperation } from "./capture.ts";

type Coverage = "complete" | "partial" | "not_checked";

export interface ScanState {
  started_at: string;
  updated_at: string;
  bookmarks: Coverage;
  folders: Coverage;
  reason: string;
  cursors?: Record<string, string> | undefined;
}

export const ScanStateSchema = Schema.Struct({
  started_at: Schema.String,
  updated_at: Schema.String,
  bookmarks: Schema.Literals(["complete", "partial", "not_checked"]),
  folders: Schema.Literals(["complete", "partial", "not_checked"]),
  reason: Schema.String,
  cursors: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});

export interface LikesScanState {
  started_at: string;
  updated_at: string;
  likes: Coverage;
  reason: string;
  cursors?: Record<string, string> | undefined;
}

export const LikesScanStateSchema = Schema.Struct({
  started_at: Schema.String,
  updated_at: Schema.String,
  likes: Schema.Literals(["complete", "partial", "not_checked"]),
  reason: Schema.String,
  cursors: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});

export type ProfileScanProfile = ProfileInfo;

export interface ProfileScanState {
  started_at: string;
  updated_at: string;
  posts: Coverage;
  reason: string;
  operation?: ProfileOperation | undefined;
  profile?: ProfileScanProfile | undefined;
  cursors?: Record<string, string> | undefined;
}
