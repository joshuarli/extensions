import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { explodeArchive } from "../../onefile-core/src/explode.ts";
import type { ExplodeOptions } from "./args.ts";

const archiveSuffixes = [".u.zip.html", ".portable.html", ".html"] as const;

export function explodedName(archivePath: string): string {
  const name = basename(archivePath);
  for (const suffix of archiveSuffixes) {
    if (name.endsWith(suffix)) return name.slice(0, -suffix.length);
  }
  return name;
}

function safeTarget(root: string, entryName: string): string {
  const normalized = entryName.replaceAll("\\", "/"),
    segments = normalized.split("/");
  if (normalized.startsWith("/") || segments.some((segment) => segment === "" || segment === ".." || segment === ".")) {
    throw new Error(`Refusing unsafe archive path: ${entryName}`);
  }
  return join(root, ...segments);
}

export async function explode(options: ExplodeOptions): Promise<string> {
  const bytes = new Uint8Array(await readFile(options.archive)),
    exploded = await explodeArchive(bytes),
    name = explodedName(options.archive),
    directory = join(options.out, name),
    htmlPath = join(directory, `${name}.html`);
  await mkdir(directory, { recursive: true });
  await writeFile(htmlPath, exploded.html);
  for (const file of exploded.files) {
    const target = safeTarget(directory, file.name);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, file.data);
  }
  return htmlPath;
}
