import { readdirSync, realpathSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Schema } from "effect";
import { AcquisitionFailure } from "./parser.ts";
import { inspectMedia } from "./media.ts";
import type { Archive, MediaObservation } from "./report.ts";

const Done = Schema.Struct({ profiles: Schema.Array(Schema.String), database: Schema.String });
const MembershipRows = Schema.Array(Schema.Struct({ shortid: Schema.String }));
const PostRows = Schema.Array(Schema.Struct({ shortid: Schema.String, username: Schema.NullOr(Schema.String), post_type: Schema.NullOr(Schema.String) }));
const MediaRows = Schema.Array(Schema.Struct({ idx: Schema.Number, url: Schema.NullOr(Schema.String) }));

type OracleDone = Schema.Schema.Type<typeof Done>;

export function parseOracleDone(input: string): OracleDone {
  const profiles = [...input.matchAll(/\bscan\s+@(\S+)/g)].map((match) => match[1] ?? "");
  if (!profiles.length || new Set(profiles).size !== profiles.length || !/\bscan\s+--saved\b/.test(input) || profiles.some((name) => !/^[A-Za-z0-9._]{1,30}$/.test(name) || name === "." || name === "..")) throw new AcquisitionFailure("oracle DONE has unrecognized scan subjects");
  return Schema.decodeUnknownSync(Done)({ profiles, database: "instagram.db" });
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
    const profiles: NonNullable<Archive["profiles"]> = {};
    const allProfiles = new Set<string>();
    for (const name of done.profiles) {
      const ids = Schema.decodeUnknownSync(MembershipRows)(members.all(name, 0)).map((row) => row.shortid);
      profiles[name] = { ids, pages: 0, complete: true };
      for (const id of ids) allProfiles.add(id);
    }
    const keys = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ username: Schema.String })))(database.prepare("SELECT DISTINCT username FROM profile_post WHERE saved = 1").all());
    if (keys.length !== 1 || !keys[0]) throw new AcquisitionFailure("oracle saved scope is unrecognized");
    const savedKey = keys[0].username;
    const saved = Schema.decodeUnknownSync(MembershipRows)(members.all(savedKey, 1)).map((row) => row.shortid);
    const posts: Archive["posts"] = {};
    const files = mediaFiles(inside(root, "."));
    const selectPost = database.prepare("SELECT shortid, username, post_type FROM post WHERE shortid = ?");
    const selectMedia = database.prepare("SELECT idx, url FROM media WHERE shortid = ? ORDER BY idx");
    for (const id of sample) {
      const post = Schema.decodeUnknownSync(PostRows)(selectPost.all(id))[0];
      if (!post) continue;
      const rows = Schema.decodeUnknownSync(MediaRows)(selectMedia.all(id));
      const observations: Array<MediaObservation | null> = [];
      for (let index = 0; index < rows.length; index++) {
        const row = rows[index];
        if (!row || row.idx !== index) throw new AcquisitionFailure("oracle media order is unrecognized");
        const video = post.post_type === "video" || /\.(?:mp4|mov|m4v|webm)(?:\?|$)/i.test(row.url ?? "");
        const name = `${id}${rows.length === 1 ? "" : `_${index + 1}`}.${video ? "mp4" : "jpg"}`;
        const candidates = files.get(name) ?? [];
        const preferred = candidates.find((path) => done.profiles.some((name) => path.includes(`/by-profile/${name}/`))) ?? candidates.find((path) => path.includes(`/by-profile/${savedKey}-saved/`)) ?? candidates[0];
        if (!preferred || basename(preferred) !== name) { observations.push(null); continue; }
        const observation = await inspectMedia(preferred, video ? "video" : "image");
        if (row.url) {
          try { observation.identity = new URL(row.url).pathname.split("/").at(-1) || null; } catch { observation.identity = null; }
        } else observation.identity = null;
        observations.push(observation);
      }
      posts[id] = { shortid: post.shortid, username: post.username, media: observations };
    }
    return { profile: [...allProfiles], profiles, saved, pages: 0, posts };
  } finally {
    database.close();
  }
}
