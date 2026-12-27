import { runXshTool } from "../../lib/xsh-tool.ts";

export const archiveProfiles = (args: readonly string[]): Promise<number | NodeJS.Signals> => runXshTool("x-profile/main.xsh", args);
