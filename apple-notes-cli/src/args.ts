import { parseCliArgs, UsageError, type ArgSchema } from "../../lib/cli.ts";

export { UsageError };

export interface ImportOptions {
  readonly server: string;
  readonly tokenFile: string;
}

export type Command =
  | { readonly kind: "help" }
  | { readonly kind: "list"; readonly folder: string | undefined }
  | { readonly kind: "import"; readonly folder: string | undefined; readonly options: ImportOptions };

const schema: ArgSchema = { values: ["server", "token-file", "folder"], flags: ["list"], maxPositionals: 0 };

export const help = `apple-notes — copy Apple Notes into Tansu once

Usage:
  dl apple-notes --list [--folder NAME]
  dl apple-notes --server URL --token-file FILE [--folder NAME]

Options:
  --list             count the notes in each folder and import nothing
  --server URL       the address of Tansu, such as https://notes.example.com
  --token-file FILE  a file with a token from: tansu client add NAME --scopes save,import
  --folder NAME      only the notes in this folder
  --help, -h         show help

Ctrl-C stops the import and ends the command with SIGINT (130 in a shell). A
second Ctrl-C stops at once. Run the same command again to continue. Notes that
were imported before are skipped. Apple Notes is only read, never changed.
`;

export function parseArgs(argv: readonly string[]): Command {
  if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) return { kind: "help" };
  const { values, flags } = parseCliArgs(argv, schema),
    folder = values.get("folder"),
    server = values.get("server"),
    tokenFile = values.get("token-file");
  if (flags.has("list")) {
    if (server !== undefined || tokenFile !== undefined) throw new UsageError("--list takes no --server or --token-file.");
    return { kind: "list", folder };
  }
  if (server === undefined || tokenFile === undefined) {
    throw new UsageError("An import needs --server and --token-file. Use --list to see the folders first.");
  }
  return { kind: "import", folder, options: { server, tokenFile } };
}
