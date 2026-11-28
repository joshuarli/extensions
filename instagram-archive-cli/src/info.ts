import { collectionDir, listCollections, readPosts, readStoredState, SAVED_SUFFIX, TAGGED_SUFFIX } from "./store.ts";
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
    const state = readStoredState(fs, collectionDir(outRoot, key), key);
    const label = state.kind === "saved" ? "Saved from @" + state.key.slice(0, -SAVED_SUFFIX.length)
      : state.kind === "tagged" ? "Tagged from @" + state.key.slice(0, -TAGGED_SUFFIX.length)
      : "@" + state.key;
    names.push(label + ": " + found);
  }
  return { collections, posts, names };
}
