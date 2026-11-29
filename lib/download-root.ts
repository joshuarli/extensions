import { homedir } from "node:os";
import { join, resolve } from "node:path";

export function downloadRoot(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env["DL_ROOT"] || join(homedir(), ".local", "share", "dl"));
}
