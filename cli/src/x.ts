import { main as archiveMain } from "../../x-archive-cli/src/main.ts";
import { main as discoverMain } from "../../x-discovery-cli/src/main.ts";

export function main(argv: readonly string[]): Promise<number> {
  return argv[0] === "discover" ? discoverMain(argv.slice(1)) : archiveMain(argv);
}
