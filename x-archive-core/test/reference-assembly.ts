import { normalizeTweetResult, type Bookmark, type Folder, type RawBookmark } from "../src/parser.ts";
import { decodeBookmark } from "../src/raw.ts";
import { collectMediaJobs } from "./reference-media.ts";
import type { ScanState, LikesScanState } from "../src/storage.ts";

function filled(value: unknown): boolean {
  if (typeof value === "string") return value.length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (value !== null && typeof value === "object") return Object.values(value).some(filled);
  return typeof value === "number" ? Number.isFinite(value) && value !== 0 : value === true;
}

export function rederiveBookmark(record: unknown): RawBookmark {
  const decoded = decodeBookmark(record);
  const raw = decoded.raw_tweet;
  if (raw === undefined || decoded.status !== "available") return decoded;
  const derived = normalizeTweetResult(raw, decoded.observed_at, decoded.tweet_id, decoded.sort_index);
  if (!derived || derived.status !== "available" || derived.tweet_id !== decoded.tweet_id) return decoded;
  const view = { ...decoded };
  for (const [key, value] of Object.entries(derived)) {
    if (key !== "raw_tweet" && filled(value)) Object.assign(view, { [key]: value });
  }
  return {
    ...view,
    status: decoded.status,
    sort_index: decoded.sort_index,
    folder_ids: decoded.folder_ids,
    observed_at: decoded.observed_at,
    raw_tweet: raw,
  };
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
