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

export function collectionKey(target: string, kind: CollectionKind): { key: string; kind: CollectionKind; username: string | null } {
  const username = target.startsWith("@") ? target.slice(1) : target;
  if (kind === "saved") return { key: (username === "" ? "account" : username) + SAVED_SUFFIX, kind, username: username === "" ? null : username };
  if (username === "") throw new Error("A profile target is required; use @username.");
  if (kind === "tagged") return { key: username + TAGGED_SUFFIX, kind, username };
  return { key: username, kind, username };
}
