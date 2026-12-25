import { join } from "node:path";
import {
  DEFAULT_MEDIA_DIRECTORY,
  type CollectionKind,
} from "../../instagram-archive-core/src/index.ts";
import type { ArchiveFs } from "./fs.ts";

export const SAVED_SUFFIX = "-saved";
export const TAGGED_SUFFIX = "-tagged";
const LEGACY_MEDIA_DIRECTORY = "images";

export function collectionDir(outRoot: string, key: string): string {
  return outRoot + "/@" + key;
}

export function prepareMediaDirectory(fs: ArchiveFs, dir: string, mediaDir: string): string {
  const destination = join(dir, mediaDir);
  if (mediaDir !== DEFAULT_MEDIA_DIRECTORY) return destination;
  const legacy = join(dir, LEGACY_MEDIA_DIRECTORY);
  if (!fs.exists(legacy)) return destination;
  if (fs.exists(destination)) {
    throw new Error("Both media folders exist. Resolve the conflict before continuing: " + legacy + " and " + destination);
  }
  if (!fs.listDirs(dir).includes(LEGACY_MEDIA_DIRECTORY)) throw new Error("Expected a media directory at " + legacy);
  fs.rename(legacy, destination);
  return destination;
}

export type CollectionTarget =
  | { readonly key: string; readonly kind: "saved"; readonly username: string | null }
  | { readonly key: string; readonly kind: "profile" | "tagged"; readonly username: string };

const SIGNED_IN_SAVED_KEY = "account" + SAVED_SUFFIX;

export function collectionTarget(target: string | null, kind: CollectionKind): CollectionTarget {
  const username = target?.replace(/^@/u, "") ?? "";
  if (kind === "saved") {
    return username === "" ? { key: SIGNED_IN_SAVED_KEY, kind, username: null } : { key: username + SAVED_SUFFIX, kind, username };
  }
  if (username === "") throw new Error("A profile target is required; use @username.");
  return { key: kind === "tagged" ? username + TAGGED_SUFFIX : username, kind, username };
}

export function storedTarget(key: string, kind: CollectionKind): CollectionTarget {
  if (kind === "saved") return { key, kind, username: key === SIGNED_IN_SAVED_KEY ? null : key.slice(0, -SAVED_SUFFIX.length) };
  return { key, kind, username: kind === "tagged" ? key.slice(0, -TAGGED_SUFFIX.length) : key };
}
