import { readdirSync, realpathSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Schema } from "effect";
import { AcquisitionFailure } from "./parser.ts";
import { inspectMedia } from "./media.ts";
import type { Archive, MediaObservation } from "./report.ts";

const Done = Schema.Struct({ profile: Schema.String, saved: Schema.String, database: Schema.String, media_dir: Schema.String, profile_pages: Schema.optional(Schema.Number) });
const MembershipRows = Schema.Array(Schema.Struct({ shortid: Schema.String }));
const PostRows = Schema.Array(Schema.Struct({ shortid: Schema.String, post_type: Schema.NullOr(Schema.String) }));
const MediaRows = Schema.Array(Schema.Struct({ idx: Schema.Number, url: Schema.NullOr(Schema.String) }));

type OracleDone = Schema.Schema.Type<typeof Done>;

export function parseOracleDone(input: string): OracleDone {
  let value: unknown;
  try { value = JSON.parse(input) as unknown; } catch { throw new AcquisitionFailure("oracle DONE is not recognized"); }
  const done = Schema.decodeUnknownSync(Done)(value);
  if (![done.profile, done.saved].every((name) => /^[A-Za-z0-9._]{1,30}$/.test(name) && name !== "." && name !== "..")) throw new AcquisitionFailure("oracle has invalid scan subjects");
  return done;
}

function inside(root: string, path: string): string {
  const result = realpathSync(isAbsolute(path) ? path : resolve(root, path));
  const rel = relative(realpathSync(root), result);
  if (rel === ".." || rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) || isAbsolute(rel)) throw new AcquisitionFailure("oracle path is outside its archive");
  return result;
}

function mediaFiles(root: string): Map<string, string[]> {
  const result = new Map<string, string[]>();
  let seen = 0;
  function walk(folder: string): void {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (++seen > 250_000) throw new AcquisitionFailure("oracle media tree is too large");
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) result.set(entry.name, [...(result.get(entry.name) ?? []), path]);
    }
  }
  walk(root);
  return result;
}

export async function readOracle(root: string, done: OracleDone, sample: string[]): Promise<Archive> {
  const database = new DatabaseSync(inside(root, done.database), { readOnly: true });
  try {
    const members = database.prepare("SELECT shortid FROM profile_post WHERE username = ? AND saved = ? ORDER BY seq");
    const profile = Schema.decodeUnknownSync(MembershipRows)(members.all(done.profile, 0)).map((row) => row.shortid);
    const saved = Schema.decodeUnknownSync(MembershipRows)(members.all(done.saved, 1)).map((row) => row.shortid);
    const posts: Archive["posts"] = {};
    const files = mediaFiles(inside(root, done.media_dir));
    const selectPost = database.prepare("SELECT shortid, post_type FROM post WHERE shortid = ?");
    const selectMedia = database.prepare("SELECT idx, url FROM media WHERE shortid = ? ORDER BY idx");
    for (const id of sample) {
      const post = Schema.decodeUnknownSync(PostRows)(selectPost.all(id))[0];
      if (!post) continue;
      const rows = Schema.decodeUnknownSync(MediaRows)(selectMedia.all(id));
      const observations: MediaObservation[] = [];
      for (let index = 0; index < rows.length; index++) {
        const row = rows[index];
        if (!row || row.idx !== index) throw new AcquisitionFailure("oracle media order is unrecognized");
        const video = post.post_type === "video" || /\.(?:mp4|mov|m4v|webm)(?:\?|$)/i.test(row.url ?? "");
        const name = `${id}${rows.length === 1 ? "" : `_${index + 1}`}.${video ? "mp4" : "jpg"}`;
        const candidates = files.get(name) ?? [];
        const preferred = candidates.find((path) => path.includes(`/by-profile/${done.profile}/`)) ?? candidates.find((path) => path.includes(`/by-profile/${done.saved}-saved/`)) ?? candidates[0];
        if (!preferred || basename(preferred) !== name) throw new AcquisitionFailure("oracle media file is missing");
        const observation = await inspectMedia(preferred, video ? "video" : "image");
        if (row.url) {
          try { observation.identity = new URL(row.url).pathname.split("/").at(-1) || null; } catch { observation.identity = null; }
        } else observation.identity = null;
        observations.push(observation);
      }
      posts[id] = { shortid: post.shortid, media: observations };
    }
    return { profile, saved, pages: done.profile_pages ?? 0, posts };
  } finally {
    database.close();
  }
}
