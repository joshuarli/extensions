import { collectionDir, collectionKind, listCollections, readPosts, SAVED_SUFFIX, TAGGED_SUFFIX } from "./store.ts";
import type { ArchiveFs } from "./fs.ts";

export interface ArchiveInfo {
  readonly collections: number;
  readonly posts: number;
  readonly names: readonly string[];
}

export function inspectArchive(fs: ArchiveFs, outRoot: string): ArchiveInfo {
  let collections = 0;
  let posts = 0;
  const names: string[] = [];
  for (const key of listCollections(fs, outRoot)) {
    collections++;
    const found = readPosts(fs, collectionDir(outRoot, key)).length;
    posts += found;
    const label = collectionKind(key) === "saved" ? "Saved from @" + key.slice(0, -SAVED_SUFFIX.length)
      : collectionKind(key) === "tagged" ? "Tagged from @" + key.slice(0, -TAGGED_SUFFIX.length)
      : "@" + key;
    names.push(label + ": " + found);
  }
  return { collections, posts, names };
}
