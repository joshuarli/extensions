import { main as appleNotesMain } from "../../apple-notes-cli/src/main.ts";
import { main as chatgptMain } from "../../chatgpt-archive-cli/src/main.ts";
import { main as hnMain } from "../../hackernews-archive-cli/src/main.ts";
import { main as instagramMain } from "../../instagram-archive-cli/src/main.ts";
import { main as letterboxdMain } from "../../letterboxd-archive-cli/src/main.ts";
import { main as oedoMain } from "../../oedo-researcher/src/cli.ts";
import { main as onefileMain } from "../../onefile-cli/src/main.ts";
import { main as xMain } from "../../x-archive-cli/src/main.ts";
import { main as youtubeMain } from "../../youtube-transcript-cli/src/main.ts";

const COMMANDS: Record<string, { description: string; run: (argv: readonly string[]) => Promise<number> }> = {
  x: { description: "archive X bookmarks, likes and profiles", run: xMain },
  onefile: { description: "save a page as a .u.zip.html archive", run: onefileMain },
  youtube: { description: "fetch a YouTube transcript or SRT", run: youtubeMain },
  chatgpt: { description: "archive ChatGPT conversations", run: chatgptMain },
  ig: { description: "archive Instagram posts, reels and saved collections", run: instagramMain },
  letterboxd: { description: "archive public Letterboxd film metadata", run: letterboxdMain },
  oedo: { description: "research Oedo Antique Market photos and vendors", run: oedoMain },
  hn: { description: "archive a Hacker News discussion", run: hnMain },
  "apple-notes": { description: "copy Apple Notes into Tansu once", run: appleNotesMain },
};

const USAGE = `dl — download and archive web content

Usage:
  dl <command> [args...]

Commands:
${Object.entries(COMMANDS).map(([name, command]) => `  ${name.padEnd(11)} ${command.description}`).join("\n")}
  help        show this help

DL_ROOT sets the download root for chatgpt, ig, letterboxd, onefile, and x (default ~/.local/share/dl).

Run \`dl <command> --help\` for a command's options.
`;

export async function main(argv: readonly string[]): Promise<number> {
  const [name, ...rest] = argv;
  if (!name || name === "help" || name === "--help" || name === "-h") {
    process.stdout.write(USAGE);
    return 0;
  }
  if (name === "--version" || name === "-v") {
    process.stdout.write("dl 0.1.0\n");
    return 0;
  }
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!command) {
    process.stderr.write(`dl: unknown command "${name}"\n${USAGE}`);
    return 2;
  }
  return command.run(rest);
}
