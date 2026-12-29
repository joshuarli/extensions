import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { Schema } from "effect";

export interface RenderArchiveOptions {
  readonly folder: string;
  readonly output?: string;
  readonly textOnly?: boolean;
}

export interface RenderArchiveResult {
  readonly output: string;
  readonly posts: number;
  readonly mode: "media" | "text-only";
  readonly bytes: number;
}

const run = promisify(execFile);
const root = join(import.meta.dirname, "../..");
const readSummary = Schema.decodeUnknownSync(Schema.Struct({ posts: Schema.Int, bytes: Schema.Int }));

export async function renderArchive(options: RenderArchiveOptions): Promise<RenderArchiveResult> {
  const output = options.output ?? join(options.folder, "archive.html");
  const mode = options.textOnly ? "text-only" : "media";
  const { stdout } = await run(join(root, "xsh/run"), [
    join(root, "x-archive/render.xsh"), options.folder, output, mode,
  ]);
  const { posts, bytes } = readSummary(JSON.parse(stdout));
  const result = { output, posts, mode, bytes } as const;
  process.stderr.write(`render_archive: wrote ${output} (${(result.bytes / (1024 * 1024)).toFixed(1)} MB, ${result.posts} posts, mode=${mode})\n`);
  return result;
}
