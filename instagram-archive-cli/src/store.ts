import { join } from "node:path";
import {
  DEFAULT_MEDIA_DIRECTORY,
  emptyCollection,
  withMembership,
  type CollectionKind,
  type CollectionState,
  type Post,
} from "../../instagram-archive-core/src/index.ts";
import { decodeCollection, encodeCollection, PostSchema } from "../../instagram-archive-core/src/index.ts";
import { Schema } from "effect";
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

export function listCollections(fs: ArchiveFs, outRoot: string): readonly string[] {
  return fs.listDirs(outRoot)
    .filter((name) => name.startsWith("@"))
    .filter((name) => fs.exists(statePath(outRoot + "/" + name)))
    .map((name) => name.slice(1));
}

export function collectionKey(target: string, kind: CollectionKind): { key: string; kind: CollectionKind; username: string | null } {
  const username = target.startsWith("@") ? target.slice(1) : target;
  if (kind === "saved") return { key: (username === "" ? "account" : username) + SAVED_SUFFIX, kind, username: username === "" ? null : username };
  if (username === "") throw new Error("A profile target is required; use @username.");
  if (kind === "tagged") return { key: username + TAGGED_SUFFIX, kind, username };
  return { key: username, kind, username };
}

export function statePath(dir: string): string {
  return dir + "/state.json";
}

export function recordsPath(dir: string): string {
  return dir + "/records.jsonl";
}

export function readState(fs: ArchiveFs, dir: string, kind: CollectionKind, key: string): CollectionState {
  const raw = fs.readText(statePath(dir));
  if (raw === null) return emptyCollection(kind, key);
  const state = decodeCollection(raw);
  if (state === null || state.key !== key || state.kind !== kind) {
    throw new Error("The collection state at " + statePath(dir) + " is unreadable or belongs to another collection.");
  }
  return state;
}

export function readStoredState(fs: ArchiveFs, dir: string, key: string): CollectionState {
  const raw = fs.readText(statePath(dir));
  if (raw === null) throw new Error("The collection at " + dir + " has no state.json.");
  const state = decodeCollection(raw);
  if (state === null || state.key !== key) {
    throw new Error("The collection state at " + statePath(dir) + " is unreadable or belongs to another collection.");
  }
  return state;
}

export function writeState(fs: ArchiveFs, dir: string, state: CollectionState): void {
  fs.mkdir(dir);
  fs.writeAtomicText(statePath(dir), encodeCollection(state));
}

export function readPosts(fs: ArchiveFs, dir: string): Post[] {
  const raw = fs.readText(recordsPath(dir));
  if (raw === null) return [];
  const posts: Post[] = [];
  for (const [index, line] of raw.split("\n").entries()) {
    if (line.trim() === "") continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      throw new Error("The records file at " + recordsPath(dir) + " line " + (index + 1) + " is unreadable.");
    }
    try {
      posts.push(Schema.decodeUnknownSync(PostSchema)(value));
    } catch {
      throw new Error("The records file at " + recordsPath(dir) + " line " + (index + 1) + " is not a valid post.");
    }
  }
  return posts;
}

export function appendPosts(fs: ArchiveFs, dir: string, posts: readonly Post[]): void {
  if (posts.length === 0) return;
  fs.mkdir(dir);
  const lines = posts.map((post) => JSON.stringify(post) + "\n").join("");
  fs.appendText(recordsPath(dir), lines);
}

export function writePosts(fs: ArchiveFs, dir: string, posts: readonly Post[]): void {
  fs.mkdir(dir);
  fs.writeAtomicText(recordsPath(dir), posts.map((post) => JSON.stringify(post) + "\n").join(""));
}

export function markPostComplete(state: CollectionState, shortcode: string): CollectionState {
  const record = state.membership[shortcode];
  if (record === undefined) return state;
  return withMembership(state, [{ ...record, complete: true }]);
}

export function markMembership(state: CollectionState, posts: readonly Post[], now: string): CollectionState {
  return withMembership(state, posts.map((post) => ({
    shortcode: post.shortcode,
    username: post.username,
    postType: post.postType,
    capturedAt: now,
    complete: false,
  })));
}
