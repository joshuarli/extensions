import { exitAs, runXshTool } from "../../lib/xsh-tool.ts";
import { main } from "./main.ts";

const args = process.argv.slice(2);
process.exitCode = args[0] === "discover"
  ? await exitAs(await runXshTool("cli/main.xsh", ["x", ...args]))
  : await main(args);
