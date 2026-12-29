import { createHash } from "node:crypto";
import { Schema } from "effect";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { downloadsRoot, writeJsonFile } from "../../x-client-core/src/state.ts";
import {
  AccountFindingSchema,
  ACCOUNT_VERSION,
  ResourceLinkSchema,
  TopicJudgmentSchema,
  appendFinds,
  deriveAccounts,
  extractResourceLinks,
  readArchiveCandidates,
  sourceUrl,
  DiscoveryStore,
  type AccountFinding,
  type DiscoveredPost,
  type FindRecord,
  type ProjectConfig,
  projectVersion,
} from "../../x-discovery-core/src/index.ts";
import { checkLinks } from "../../x-discovery-core/src/links.ts";
import { classifyTopic } from "../../x-discovery-core/src/topic.ts";

function storePath(outDir: string): string {
  return join(outDir, "discovery.db");
}

export interface DeriveSummary {
  posts: number;
  topics: number;
  links: number;
  accounts: number;
  cached: boolean;
  linkChecks: number | null;
}

export async function deriveFindings(options: {
  outDir: string;
  project: ProjectConfig;
  checkLinks?: boolean;
  linkBudget?: number;
}): Promise<DeriveSummary> {
  const store = new DiscoveryStore(storePath(options.outDir));
  try {
    const posts = store.allPosts();
    const topics = posts.map((post) => classifyTopic(post, options.project));
    const links = posts.flatMap((post) => extractResourceLinks(post, options.project));
    const version = projectVersion(options.project) + "/" + ACCOUNT_VERSION + "/derivation-2";
    const inputHash = createHash("sha256").update(JSON.stringify(
      posts.map((post) => JSON.stringify([
        post.tweet_id,
        post.author_id,
        post.author_handle,
        post.full_text,
        post.urls,
        post.relationship?.kind ?? "original",
      ])),
    )).digest("hex").slice(0, 16);
    const raw = store.derivation(inputHash, version);
    let cached: AccountFinding[] | null = null;
    if (raw !== null) {
      try {
        cached = [...Schema.decodeUnknownSync(Schema.Array(AccountFindingSchema))(raw)];
      } catch {
        cached = null;
      }
    }
    const accounts = cached ?? deriveAccounts(posts, topics, links);
    if (!cached) store.saveDerivation(inputHash, version, accounts);
    writeJsonFile(join(options.outDir, "topics.json"), topics, 0o644);
    writeJsonFile(join(options.outDir, "links.json"), links, 0o644);
    writeJsonFile(join(options.outDir, "accounts.json"), accounts, 0o644);
    let linkChecks: number | null = null;
    if (options.checkLinks) {
      const checks = await checkLinks(links, options.linkBudget ?? 3);
      writeJsonFile(join(options.outDir, "link-checks.json"), checks, 0o644);
      linkChecks = checks.length;
    }
    return { posts: posts.length, topics: topics.length, links: links.length, accounts: accounts.length, cached: cached !== null, linkChecks };
  } finally {
    store.close();
  }
}

export function buildReport(outDir: string): string {
  const store = new DiscoveryStore(storePath(outDir));
  try {
    let accounts: AccountFinding[] = [];
    try {
      const persisted: unknown = JSON.parse(readFileSync(join(outDir, "accounts.json"), "utf8"));
      accounts = [...Schema.decodeUnknownSync(Schema.Array(AccountFindingSchema))(persisted)];
    } catch {
      accounts = [];
    }
    const runs = store.runs();
    const lines = ["# Arthouse discovery", ""];
    lines.push("Runs: " + runs.length + ". Latest stop reason: " + (runs[0]?.stopReason ?? "none") + ".", "");
    for (const account of accounts.slice(0, 20)) {
      lines.push("## @" + account.handle + " (" + account.author_id + ")");
      lines.push("Role: " + account.role + ". Relevant posts: " + account.relevant_posts
        + "/" + account.posts_examined + ". Resource links: " + account.resource_links
        + ". Uncertainty: " + account.uncertainty + ".");
      lines.push(account.reason);
      for (const example of account.examples) {
        lines.push("- " + example.source_url + " — score " + example.score + ": " + example.text);
      }
      for (const link of account.link_examples) lines.push("- link: " + link);
      lines.push("");
    }
    return lines.join("\n");
  } finally {
    store.close();
  }
}

export function bootstrapCandidates(outDir: string): ReturnType<typeof readArchiveCandidates> {
  const candidates = readArchiveCandidates(downloadsRoot());
  writeJsonFile(join(outDir, "candidates.json"), candidates, 0o644);
  return candidates;
}

export function trackFinds(options: {
  outDir: string;
  project: ProjectConfig;
  ledgerPath?: string | undefined;
}): { added: number; duplicates: number; accounts: string[] } {
  const ledgerPath = options.ledgerPath ?? join(options.outDir, "finds.jsonl");
  const store = new DiscoveryStore(storePath(options.outDir));
  let posts: DiscoveredPost[];
  try {
    posts = store.allPosts();
  } finally {
    store.close();
  }
  const topicsRaw: unknown = JSON.parse(readFileSync(join(options.outDir, "topics.json"), "utf8"));
  const linksRaw: unknown = JSON.parse(readFileSync(join(options.outDir, "links.json"), "utf8"));
  const topics = Schema.decodeUnknownSync(Schema.Array(TopicJudgmentSchema))(topicsRaw);
  const links = Schema.decodeUnknownSync(Schema.Array(ResourceLinkSchema))(linksRaw);
  const topicByTweet = new Map(topics.map((topic) => [topic.tweet_id, topic]));
  const linksByTweet = new Map<string, string[]>();
  for (const link of links) {
    const existing = linksByTweet.get(link.source_tweet_id) ?? [];
    existing.push(link.url);
    linksByTweet.set(link.source_tweet_id, existing);
  }
  const at = new Date().toISOString();
  const records: FindRecord[] = [];
  const handles = new Set<string>();
  for (const post of posts) {
    const topic = topicByTweet.get(post.tweet_id);
    const postLinks = linksByTweet.get(post.tweet_id) ?? [];
    if (topic?.verdict !== "relevant" && postLinks.length === 0) continue;
    handles.add(post.author_handle);
    records.push({
      tweet_id: post.tweet_id,
      author_id: post.author_id,
      author_handle: post.author_handle,
      source_url: sourceUrl(post),
      topic_score: topic?.score ?? 0,
      links: postLinks,
      note: post.full_text.slice(0, 300) + (topic ? " — " + topic.reason : " — resource link"),
      discovered_at: at,
      status: "seen",
    });
  }
  const result = appendFinds(ledgerPath, records);
  return { ...result, accounts: [...handles] };
}
