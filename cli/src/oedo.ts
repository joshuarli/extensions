import { exitAs, runXshTool } from "../../lib/xsh-tool.ts";

export const main = async (argv: readonly string[]): Promise<number> => exitAs(await runXshTool("oedo-researcher/main.xsh", argv));
