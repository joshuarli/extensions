import { exitAs, runXshTool } from "../../lib/xsh-tool.ts";

process.exitCode = await exitAs(await runXshTool("x-discovery/main.xsh", process.argv.slice(2)));
