import { Schema } from "effect";
import { type Bookmark, type Folder, type ProfileInfo } from "./parser.ts";
import { rederiveBookmark } from "./raw.ts";
import { collectMediaJobs } from "./media.ts";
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

export function assembleBookmarkArchive(
  rawBookmarks: unknown[],
  rawFolders: unknown[],
  state: ScanState | null,
  userId: string,
): {
  export_metadata: object;
  folders: Folder[];
  bookmarks: Array<Bookmark & { folders: string[] }>;
} {
  const bookmarks = rawBookmarks.map(rederiveBookmark);
  const folders = rawFolders
    .filter((folder): folder is Folder =>
      typeof (folder as Folder | null)?.id === "string"
      && typeof (folder as Folder | null)?.name === "string") as Folder[];
  const names = new Map(folders.map((folder) => [folder.id, folder.name]));
  const withFolders = bookmarks.map((bookmark) => ({
    ...bookmark,
    folders: bookmark.folder_ids.map((id) => names.get(id) ?? id),
  })).sort((a, b) => b.sort_index?.localeCompare(a.sort_index ?? "") ?? -1);
  const available = withFolders.filter((bookmark) => bookmark.status === "available").length;
  return {
    export_metadata: {
      tool: "x-bookmarks",
      schema_version: 3,
      kind: "cumulative",
      exported_at: new Date().toISOString(),
      user_id: userId,
      collection: {
        bookmarks: state?.bookmarks ?? "not_checked",
        folders: state?.folders ?? "not_checked",
        reason: state?.reason ?? "not_scanned",
      },
      stats: {
        total_bookmarks: withFolders.length,
        available_bookmarks: available,
        unavailable_bookmarks: withFolders.length - available,
        total_folders: folders.length,
      },
    },
    folders,
    bookmarks: withFolders,
  };
}

export function assembleLikesArchive(
  rawLikes: unknown[],
  state: LikesScanState | null,
  userId: string,
): {
  export_metadata: object;
  likes: Bookmark[];
} {
  const likes = rawLikes.map(rederiveBookmark);
  const withMedia = collectMediaJobs(likes);
  likes.sort((a, b) => b.sort_index?.localeCompare(a.sort_index ?? "") ?? -1);
  const available = likes.filter((like) => like.status === "available").length;
  return {
    export_metadata: {
      tool: "x-likes",
      schema_version: 3,
      kind: "cumulative",
      exported_at: new Date().toISOString(),
      user_id: userId,
      collection: {
        likes: state?.likes ?? "not_checked",
        reason: state?.reason ?? "not_scanned",
      },
      stats: {
        total_likes: likes.length,
        available_likes: available,
        unavailable_likes: likes.length - available,
        media_items: withMedia.jobs.length,
        media_missing: withMedia.missing,
      },
    },
    likes,
  };
}

export type { Bookmark, Folder };
