import type { ArchiveDb } from "./archive-db.ts";
import { SAVED_SUFFIX, TAGGED_SUFFIX } from "./store.ts";

export interface ArchiveInfo {
  readonly collections: number;
  readonly posts: number;
  readonly names: readonly string[];
}

export function inspectArchive(db: ArchiveDb): ArchiveInfo {
  let collections = 0;
  let posts = 0;
  const names: string[] = [];
  for (const key of db.listCollections()) {
    collections++;
    const found = db.postCount(key);
    posts += found;
    const state = db.collection(key);
    if (state === undefined) throw new Error("Missing collection: " + key);
    const label = state.kind === "saved" ? "Saved from @" + state.key.slice(0, -SAVED_SUFFIX.length)
      : state.kind === "tagged" ? "Tagged from @" + state.key.slice(0, -TAGGED_SUFFIX.length)
      : "@" + state.key;
    names.push(label + ": " + found);
  }
  return { collections, posts, names };
}
