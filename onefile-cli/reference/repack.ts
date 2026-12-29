import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { ONEFILE_LOADER_SOURCE } from "../../lib/generated/assets.ts";
import { explodeArchive } from "../../onefile-core/src/explode.ts";
import { buildInlinePolyglot, buildPolyglot } from "../../onefile-core/src/polyglot.ts";
import type { RepackOptions } from "./args.ts";

const archiveSuffixes = [".u.zip.html", ".portable.html", ".html"] as const;

export function repackedBase(archivePath: string): string {
  const name = basename(archivePath);
  for (const suffix of archiveSuffixes) {
    if (name.endsWith(suffix)) return name.slice(0, -suffix.length);
  }
  return name;
}

export function repackedFilename(archivePath: string, portable: boolean): string {
  return `${repackedBase(archivePath)}${portable ? ".portable.html" : ".u.zip.html"}`;
}

export async function repack(options: RepackOptions): Promise<string> {
  const bytes = new Uint8Array(await readFile(options.archive)),
    exploded = await explodeArchive(bytes),
    target = join(options.out, repackedFilename(options.archive, options.portable));
  if (resolve(target) === resolve(options.archive)) {
    throw new Error("The archive already has that layout; choose another --out");
  }
  const request = {
      pageHtml: new TextDecoder().decode(exploded.html),
      loaderSource: ONEFILE_LOADER_SOURCE,
      resources: exploded.files,
      sourceUrl: exploded.metadata.sourceUrl,
      capturedAtMs: exploded.metadata.capturedAtMs,
      unresolved: exploded.metadata.unresolved,
    },
    archive = options.portable ? await buildInlinePolyglot(request) : await buildPolyglot(request);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, archive.fileBytes);
  return target;
}
