import { fileURLToPath } from "node:url";
import { runXshTool } from "../../lib/xsh-tool.ts";

const profileArchiver = fileURLToPath(new URL("../../x-profile/x-profile", import.meta.url));

export const archiveProfiles = (args: readonly string[]): Promise<number | NodeJS.Signals> => runXshTool(profileArchiver, args);
