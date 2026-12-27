import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const FORWARDED = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

export const profileArchiver = fileURLToPath(new URL("../../x-profile/x-profile", import.meta.url));

/** Run the XSH profile archiver and return its exit status, or the signal that ended it. */
export async function archiveProfiles(args: readonly string[], program: string = profileArchiver): Promise<number | NodeJS.Signals> {
  // In a process group of its own, the archiver sees each signal once, whoever sent it.
  const child = spawn(program, args, { stdio: "inherit", detached: true });
  const forward = (signal: NodeJS.Signals): void => {
    child.kill(signal);
  };
  for (const signal of FORWARDED) process.on(signal, forward);
  try {
    return await new Promise<number | NodeJS.Signals>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code, signal) => resolve(code ?? signal!));
    });
  } finally {
    for (const signal of FORWARDED) process.off(signal, forward);
  }
}
