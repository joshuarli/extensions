import { fileURLToPath } from "node:url";
import { exitAs, runXshTool } from "../../lib/xsh-tool.ts";

const archiver = fileURLToPath(new URL("../../letterboxd/letterboxd", import.meta.url));

export async function main(argv: readonly string[]): Promise<number> {
  return exitAs(await runXshTool(archiver, argv));
}
