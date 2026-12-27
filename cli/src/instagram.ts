import { exitAs, runXshTool } from "../../lib/xsh-tool.ts";

export const main = async (argv: readonly string[]): Promise<number> => exitAs(await runXshTool("instagram/main.xsh", argv));
