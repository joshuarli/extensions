import { UsageError } from "../../lib/cli.ts";
import { help, parseArgs } from "./args.ts";
import { runSpike } from "./run.ts";

try {
  const args = parseArgs(process.argv.slice(2));
  if (args.kind === "help") process.stdout.write(help);
  else {
    const result = await runSpike(args);
    if (!result.ok) {
      process.stderr.write(`instagram: ${result.reason}\n`);
      process.exitCode = 1;
    } else process.stdout.write("Instagram spike complete; see ~/.local/share/instagram-spike/report.md\n");
  }
} catch (error) {
  process.stderr.write(`instagram: ${error instanceof UsageError ? error.message : "unexpected local failure"}\n`);
  process.exitCode = error instanceof UsageError ? 2 : 1;
}
