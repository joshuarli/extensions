import {
  parseTaggedPage,
  parseTimelinePage,
  type CollectionKind,
  type Post,
} from "../../instagram-archive-core/src/index.ts";
import type { InstagramClient } from "../../instagram-client-core/src/index.ts";
import { InstagramRequestFailure } from "../../instagram-client-core/src/index.ts";
import type { ProgressReporter } from "../../lib/progress.ts";
import type { ArchiveDb } from "./archive-db.ts";
import { collectionKey } from "./store.ts";

export interface ScanInput {
  readonly target: string;
  readonly kind: CollectionKind;
  readonly limit: number | null;
}

export interface ScanDeps {
  readonly client: InstagramClient;
  readonly db: ArchiveDb;
  readonly reporter: ProgressReporter;
  readonly now: () => number;
  readonly signal: AbortSignal;
  readonly pause: (signal: AbortSignal) => Promise<void>;
}

export interface ScanSummary {
  readonly key: string;
  readonly written: number;
  readonly total: number;
  readonly complete: boolean;
}

export function scanTarget(input: ScanInput, deps: ScanDeps, onPark: (failure: InstagramRequestFailure, key: string, last: string | null) => void): Promise<ScanSummary> {
  const { key, kind, username } = collectionKey(input.target, input.kind);
  return runScan(input, deps, { key, kind, username }, onPark);
}

async function runScan(
  input: ScanInput,
  deps: ScanDeps,
  target: { key: string; kind: "profile" | "saved" | "tagged"; username: string | null },
  onPark: (failure: InstagramRequestFailure, key: string, last: string | null) => void,
): Promise<ScanSummary> {
  const { client, db, reporter, signal, pause } = deps;
  const { key, kind, username } = target;
  const state = db.requireKind(key, kind);
  const known = new Set(db.postShortcodes(key));
  let written = 0;
  let last: string | null = null;

  function commit(newPosts: readonly Post[], cursor: string | null, complete: boolean): void {
    db.commitScan({ key, kind, cursor, complete }, newPosts, new Date(deps.now()).toISOString());
    written += newPosts.length;
  }

  try {
    if (kind === "saved") {
      if (signal.aborted) throw new InstagramRequestFailure("stopped", "Stopped by user.", "saved");
      reporter.update({ phase: "list saved", done: 0, total: 0 });
      const codes = await client.savedShortcodes(signal, username);
      const posts: Post[] = [];
      for (const shortcode of codes) {
        if (known.has(shortcode)) continue;
        posts.push({
          shortcode,
          username: null,
          postType: "image",
          caption: null,
          media: [],
        });
        known.add(shortcode);
        last = shortcode;
        if (input.limit !== null && posts.length >= input.limit) break;
      }
      commit(posts, null, true);
    } else {
      const session = kind === "tagged"
        ? await client.openTaggedProfile(target.username ?? key, signal)
        : await client.openProfile(target.username ?? key, signal);
      const readPage = (cursor: string | null) => kind === "tagged"
        ? client.taggedPage(session, cursor, signal)
        : client.profilePage(session, cursor, signal);
      const operation = kind === "tagged" ? "profile.tagged" : "profile.posts";
      let cursor = state?.complete === false ? state.cursor : null;
      let hasNext = true;
      let first = true;
      while (hasNext) {
        if (signal.aborted) throw new InstagramRequestFailure("stopped", "Stopped by user.", operation);
        if (!first) await pause(signal);
        first = false;
        const page = await readPage(cursor);
        const parsed = kind === "tagged"
        ? parseTaggedPage(page.posts, target.username)
        : parseTimelinePage(page.posts, target.username);
        const fresh: Post[] = [];
        for (const post of parsed) {
          if (known.has(post.shortcode)) continue;
          fresh.push(post);
          known.add(post.shortcode);
        }
        const remaining = input.limit === null ? fresh.length : input.limit - written;
        const accepted = fresh.slice(0, remaining);
        for (const post of accepted) last = post.shortcode;
        const pageConsumed = accepted.length === fresh.length;
        const exhausted = pageConsumed && (!page.hasNext || page.cursor === null);
        if (pageConsumed) cursor = page.cursor;
        commit(accepted, cursor, exhausted);
        hasNext = !exhausted && written < (input.limit ?? Number.MAX_SAFE_INTEGER);
        reporter.update({ phase: "scan " + key, done: written, total: known.size });
      }
    }
  } catch (error) {
    if (error instanceof InstagramRequestFailure && error.kind !== "stopped") {
      onPark(error, key, last);
    }
    throw error;
  }

  const total = db.postCount(key);
  reporter.finish("scanned " + key + ": " + written + " new, " + total + " total");
  return { key, written, total, complete: db.collection(key)?.complete ?? false };
}
