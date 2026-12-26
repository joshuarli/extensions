import { createInterruptController, dieBySignal, UsageError } from "../../lib/cli.ts";
import { readBrowserSession } from "../../lib/x-session.ts";
import { parseArgs, USAGE } from "./args.ts";
import { bootstrapCandidates, buildReport, collectFeed, deriveFindings, trackFinds } from "./run.ts";
import { loadProject } from "../../x-discovery-core/src/project.ts";
import { observeOperation } from "./observe.ts";
import { enrichCandidates } from "./enrich.ts";
import { followHandles } from "./follow.ts";

export async function main(argv: readonly string[]): Promise<number> {
  const interrupt = createInterruptController(
    "Stopping after the current page. Saved pages, appearances and checkpoints are kept. Ctrl-C again to force exit.",
  );
  try {
    const command = parseArgs(argv);
    if (command.kind === "help") {
      process.stdout.write(USAGE);
      return 0;
    }
    if (command.kind === "version") {
      process.stdout.write("x-discovery-cli 0.2.0\n");
      return 0;
    }
    const { args } = command;
    const project = loadProject(args.project);
    const status = (message: string): void => { process.stderr.write(message + "\n"); };
    const finish = (status = 0): number | Promise<never> => interrupt.stopped() ? dieBySignal(interrupt) : status;
    if (command.kind === "collect") {
      const summary = await collectFeed({
        outDir: args.outDir,
        maxPages: args.maxPages,
        feed: args.feed,
        signal: interrupt.signal,
        cdpUrl: args.cdpUrl,
        backend: args.backend,
        session: args.session,
        onStatus: status,
      });
      process.stdout.write("run=" + summary.runId + " account=" + summary.accountId
        + " pages=" + summary.pages + " posts=" + summary.posts + " new=" + summary.newPosts
        + " reason=" + summary.stopReason + "\n" + summary.outDir + "\n");
      return finish();
    }
    if (command.kind === "derive") {
      const summary = await deriveFindings({ outDir: args.outDir, project, checkLinks: args.checkLinks });
      process.stdout.write("posts=" + summary.posts + " topics=" + summary.topics
        + " links=" + summary.links + " accounts=" + summary.accounts
        + " cached=" + summary.cached + (summary.linkChecks === null ? "" : " linkChecks=" + summary.linkChecks) + "\n");
      return finish();
    }
    if (command.kind === "report") {
      process.stdout.write(buildReport(args.outDir));
      return finish();
    }
    if (command.kind === "track") {
      const result = trackFinds({ outDir: args.outDir, project, ledgerPath: args.ledger });
      process.stdout.write("added=" + result.added + " duplicates=" + result.duplicates
        + " accounts=" + result.accounts.length + "\n");
      return finish();
    }
    if (command.kind === "bootstrap") {
      const candidates = bootstrapCandidates(args.outDir);
      process.stdout.write("candidates=" + candidates.length + " " + args.outDir + "/candidates.json\n");
      return finish();
    }
    if (command.kind === "follow") {
      const result = await followHandles({
        handles: args.handles,
        project,
        ledgerPath: args.ledger,
        outDir: args.outDir,
        dryRun: args.dryRun,
        cdpUrl: args.cdpUrl,
        backend: args.backend,
        session: args.session,
        signal: interrupt.signal,
        onStatus: status,
      });
      process.stdout.write("followed=" + result.followed.join(",") + " already=" + result.alreadyFollowing.join(",")
        + " dry=" + result.skipped.join(",") + " failures=" + result.failures.length + "\n");
      for (const failure of result.failures) process.stderr.write(failure + "\n");
      return finish(result.failures.length > 0 ? 1 : 0);
    }
    if (command.kind === "enrich") {
      const result = await enrichCandidates({
        outDir: args.outDir,
        handles: args.handles,
        maxPages: args.maxPages,
        cdpUrl: args.cdpUrl,
        backend: args.backend,
        session: args.session,
        signal: interrupt.signal,
        onStatus: status,
      });
      process.stdout.write("handles=" + result.handles + " posts=" + result.posts
        + " failures=" + result.failures.length + "\n");
      for (const failure of result.failures) process.stderr.write(failure + "\n");
      return finish();
    }
    const session = await readBrowserSession(args.cdpUrl);
    const observed = await observeOperation({
      operation: "HomeTimeline",
      cdpUrl: args.cdpUrl,
      accountId: session.userId,
      outDir: args.outDir,
      signal: interrupt.signal,
      onStatus: status,
    });
    process.stdout.write("observations=" + observed.observations.length + " " + observed.recipePath + "\n");
    return finish();
  } catch (error) {
    if (interrupt.stopped()) {
      process.stderr.write("Interrupted. Saved pages and checkpoints are kept; the next run starts at the head.\n");
      return dieBySignal(interrupt);
    }
    if (error instanceof UsageError) {
      process.stderr.write(error.message + "\n");
      return 2;
    }
    process.stderr.write("x discover failed: " + (error instanceof Error ? error.message : String(error)) + "\n");
    return 1;
  } finally {
    interrupt.close();
  }
}
