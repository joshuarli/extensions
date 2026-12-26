import { closeSync, existsSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { extname, join } from "node:path";
import { fetchResourceBytes } from "../../onefile-core/src/fetch-resource.ts";
import { collectMediaJobs } from "../../x-archive-core/src/media.ts";
import { pictureUrl, profilePageHtml, type ProfileSnapshot, type ReadImage } from "../../x-archive-core/src/profile-html.ts";

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  ".gif": "image/gif", ".jpg": "image/jpeg", ".png": "image/png", ".webp": "image/webp",
};

export interface ProfilePageOptions {
  readonly folder: string;
  readonly filename: string;
  readonly offline: boolean;
  readonly signal: AbortSignal;
}

export interface ProfilePageResult {
  readonly pictures: number;
  readonly missingPictures: number;
}

function savedPicture(path: string | undefined): Awaited<ReturnType<ReadImage>> {
  const mime = path && MIME_BY_EXTENSION[extname(path)];
  return path && mime && existsSync(path) ? { data: readFileSync(path), mime } : null;
}

export async function writeProfilePage(snapshot: ProfileSnapshot, options: ProfilePageOptions): Promise<ProfilePageResult> {
  const savedPaths = new Map(collectMediaJobs(snapshot.posts).jobs
    .map((job) => [job.url, join(options.folder, "media", job.filename)]));
  let pictures = 0, missingPictures = 0;
  const readImage: ReadImage = async (url) => {
    const fetched = options.offline || options.signal.aborted
      ? null : await fetchResourceBytes(pictureUrl(url), undefined, "https://x.com/").catch(() => null);
    const picture = fetched ?? savedPicture(savedPaths.get(url));
    if (picture) pictures += 1;
    else missingPictures += 1;
    return picture;
  };
  const output = join(options.folder, options.filename), partial = output + ".part";
  try {
    const descriptor = openSync(partial, "w", 0o644);
    try {
      for await (const chunk of profilePageHtml(snapshot, readImage)) {
        const bytes = Buffer.from(chunk);
        for (let written = 0; written < bytes.length;) written += writeSync(descriptor, bytes, written);
      }
    } finally {
      closeSync(descriptor);
    }
    renameSync(partial, output);
  } finally {
    rmSync(partial, { force: true });
  }
  return { pictures, missingPictures };
}
