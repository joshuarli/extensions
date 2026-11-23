import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Effect } from "effect";
import { InstagramBrowser } from "../../instagram-archive-core/src/browser.ts";
import { collectProfile, collectSaved, parseSample } from "../../instagram-archive-core/src/collector.ts";
import { acquirePost } from "../../instagram-archive-core/src/media.ts";
import { parseOracleDone, readOracle } from "../../instagram-archive-core/src/oracle.ts";
import { AcquisitionFailure } from "../../instagram-archive-core/src/parser.ts";
import { compareArchives, renderReport, type Archive } from "../../instagram-archive-core/src/report.ts";

interface Options { cdpUrl: string; sample: string; out: string }
const empty = (): Archive => ({ profile: [], saved: [], pages: 0, profileComplete: false, savedComplete: false, posts: {} });

async function outputDirectory(input: string): Promise<string> {
  const path = resolve(input);
  const repo = await realpath(fileURLToPath(new URL("../../", import.meta.url)));
  let existing = path;
  while (true) {
    try { existing = await realpath(existing); break; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const parent = dirname(existing);
      if (parent === existing) throw new AcquisitionFailure("output parent is unavailable");
      existing = parent;
    }
  }
  for (const candidate of [path, existing]) {
    const rel = relative(repo, candidate);
    if (!rel || (!rel.startsWith("../") && rel !== ".." && !isAbsolute(rel))) throw new AcquisitionFailure("output directory must be outside the repository");
  }
  await mkdir(path, { recursive: true });
  const actual = await realpath(path);
  const rel = relative(repo, actual);
  if (!rel || (!rel.startsWith("../") && rel !== ".." && !isAbsolute(rel))) throw new AcquisitionFailure("output directory must be outside the repository");
  return actual;
}

async function spike(options: Options): Promise<void> {
  const base = await outputDirectory(join(homedir(), ".local", "share", "instagram-spike"));
  const oracleRoot = join(base, "oracle");
  const reportPath = join(base, "report.md");
  let reference = empty();
  const actual = empty();
  let sample: string[] = [];
  let savedScrolls = 0;
  let browser: InstagramBrowser | null = null;
  let failure: AcquisitionFailure | null = null;
  try {
    const marker = parseOracleDone(await readFile(join(oracleRoot, "DONE"), "utf8"));
    sample = parseSample(await readFile(options.sample, "utf8"));
    reference = await readOracle(oracleRoot, marker, sample);
    const out = await outputDirectory(options.out);
    browser = await InstagramBrowser.open(options.cdpUrl, out);
    actual.profiles = {};
    const profileIds = new Set<string>();
    for (const name of marker.profiles) {
      await browser.navigate(`/${name}/`);
      const profile = await collectProfile(browser, name);
      actual.profiles[name] = { ids: profile.ids, pages: profile.pages, complete: true };
      for (const id of profile.ids) profileIds.add(id);
      actual.pages = Math.max(actual.pages, profile.pages);
    }
    actual.profile = [...profileIds];
    actual.profileComplete = true;
    await browser.navigate("/saved/all-posts/");
    const saved = await collectSaved(browser);
    savedScrolls = saved.scrolls;
    actual.saved = saved.ids;
    actual.savedComplete = true;
    for (const id of sample) actual.posts[id] = await acquirePost(browser, id, out);
    await browser.finish();
  } catch (error) {
    try { browser?.check(); } catch (latched) { error = latched; }
    failure = error instanceof AcquisitionFailure ? error : new AcquisitionFailure("unrecognized response or local acquisition failure");
    browser?.stop(failure.message);
  } finally {
    if (browser) {
      try { await browser.close(); } catch { failure ??= new AcquisitionFailure("could not close the owned browser tab"); }
    }
    const report = compareArchives(sample, reference, actual);
    const contents = renderReport(report, failure?.message, { pages: actual.pages, savedScrolls });
    await mkdir(base, { recursive: true });
    await writeFile(reportPath, contents, { mode: 0o600 });
    await writeFile(join(base, "run.log"), failure ? `Stopped: ${failure.message}\n` : "Instagram spike complete\n", { mode: 0o600 });
  }
  if (failure) throw failure;
}

export async function runSpike(options: Options): Promise<{ ok: true } | { ok: false; reason: string }> {
  return Effect.runPromise(Effect.tryPromise({ try: () => spike(options), catch: (error) => error instanceof AcquisitionFailure ? error : new AcquisitionFailure("local output failure") }).pipe(
    Effect.map(() => ({ ok: true as const })),
    Effect.catch((error) => Effect.succeed({ ok: false as const, reason: error.message })),
  ));
}
