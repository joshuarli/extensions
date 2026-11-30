import { appendFileSync, existsSync, unlinkSync } from "node:fs";
import {
  abortableSleep,
  InstagramRequestFailure,
  type InstagramClient,
} from "../../instagram-client-core/src/index.ts";
import { parseTimelineNode } from "../../instagram-archive-core/src/index.ts";
import { downloadPostImages } from "./media.ts";
import {
  KEYWORD_INITIAL_QUERY,
  KEYWORD_PAGINATION_QUERY,
  PROFILE_PAGE_QUERY,
  SEARCH_CONNECTION_KEY,
  extractHashtags,
  extractMentions,
  parseProfileData,
  parseSearchData,
  profileUrl,
  searchUrl,
} from "./parse.ts";
import { writeAtomic, type ResearchStore } from "./store.ts";
import type { CapturedQuery, ProfileDetails, ResearchPost, ResearchState, Vendor } from "./types.ts";
import { mentionCandidates, mentionVendor, rankVendors, withDetails } from "./vendors.ts";

export const DEFAULT_QUERIES = [
  "#大江戸骨董市",
  "#oedoantiquemarket",
  "#oedo_antique_market",
  "#骨董市",
  "#古道具",
  "#古美術",
  "#蚤の市",
  "#アンティーク",
  "#antiquemarket",
  "#japaneseantiques",
  "#tokyoantiques",
  "#骨董",
  "#古物",
  "#tokyofleamarket",
  "#antiquejapan",
  "oedo antique market",
  "大江戸骨董市",
  "oedo antique market tokyo",
  "oedo antique market vendors",
  "oedo antique market stalls",
  "骨董市",
  "japanese antique market",
  "tokyo antique market",
  "oedo antiques",
  "大江戸骨董市 古道具",
  "oedo antique market 2026",
  "oedo antique market 2025",
  "oedo antique market sunday",
  "oedo antique market tokyo international forum",
  "tokyo international forum antique market",
  "oedo antique market dealer",
  "oedo antique market ceramics",
  "oedo antique market textiles",
  "japanese antique dealer",
  "japanese antiques tokyo",
  "antique dealer tokyo",
  "antique market japan",
  "tokyo flea market antiques",
  "大江戸骨董市 東京",
  "大江戸骨董市 有楽町",
  "大江戸骨董市 東京国際フォーラム",
  "大江戸骨董市 蚤の市",
  "大江戸骨董市 アンティーク",
  "大江戸骨董市 古美術",
  "大江戸骨董市 古物",
  "大江戸骨董市 骨董",
  "骨董市 東京",
  "骨董市 有楽町",
  "古道具 市",
  "蚤の市 東京",
  "アンティーク 市 東京",
  "古美術 市",
  "東京国際フォーラム 骨董",
  "有楽町 骨董市",
  "骨董 古道具 東京",
] as const;

export interface ResearchOptions {
  readonly outRoot: string;
  readonly mediaDirectory: string;
  readonly queries: readonly string[];
  readonly limitPosts: number;
  readonly limitVendors: number;
  readonly pagesPerQuery: number;
  readonly maxImagesPerPost: number;
  readonly pauseMs: number;
  readonly maxBytes: number;
  readonly rateLimitRetries: number;
  readonly resume: boolean;
  readonly extend: boolean;
  readonly vendorPosts: number;
  readonly vendorLimit: number;
}

export interface ResearchDeps {
  readonly client: InstagramClient;
  readonly store: ResearchStore;
  readonly signal: AbortSignal;
  readonly report: (message: string) => void;
  readonly onImage: (count: number) => void;
}

export interface ResearchReport {
  readonly posts: number;
  readonly images: number;
  readonly skippedVideos: number;
  readonly vendors: number;
  readonly statePath: string;
}

function toCaptured(form: URLSearchParams, friendly: string): CapturedQuery | undefined {
  const docId = form.get("doc_id");
  if (docId === null || docId === "") return undefined;
  try {
    const variables = JSON.parse(form.get("variables") ?? "null") as unknown;
    if (variables === null || typeof variables !== "object" || Array.isArray(variables)) return undefined;
    return { docId, friendly, variables: variables as Record<string, unknown> };
  } catch {
    return undefined;
  }
}

async function captureKeywordSession(client: InstagramClient, query: string, signal: AbortSignal, report: (message: string) => void): Promise<{
  readonly initial: CapturedQuery;
  readonly pagination: CapturedQuery | undefined;
}> {
  const captured: Record<string, CapturedQuery> = {};
  const stop = client.observeRequests((request) => {
    if (request.method.toUpperCase() !== "POST" || !request.url.includes("/api/graphql")) return;
    const form = new URLSearchParams(request.postData ?? "");
    const friendly = form.get("fb_api_req_friendly_name") ?? "";
    if (friendly !== KEYWORD_INITIAL_QUERY && friendly !== KEYWORD_PAGINATION_QUERY) return;
    const value = toCaptured(form, friendly);
    if (value !== undefined) captured[friendly] = value;
  });
  try {
    await client.navigate(searchUrl(query), signal);
    for (let attempt = 0; attempt < 60 && captured[KEYWORD_PAGINATION_QUERY] === undefined; attempt++) {
      await abortableSleep(250, signal);
      if (attempt % 6 === 5) {
        await client.scrollToBottom(signal).catch((error: unknown) => {
          if (!signal.aborted) report("search scroll failed: " + String(error));
        });
      }
    }
    const initial = captured[KEYWORD_INITIAL_QUERY];
    if (initial === undefined) {
      throw new InstagramRequestFailure("unrecognized", "Instagram did not issue the keyword search query.", "keyword.search");
    }
    return { initial, pagination: captured[KEYWORD_PAGINATION_QUERY] };
  } finally {
    stop();
  }
}

async function captureProfileSession(client: InstagramClient, username: string, signal: AbortSignal): Promise<CapturedQuery> {
  let captured: CapturedQuery | undefined;
  const stop = client.observeRequests((request) => {
    if (request.method.toUpperCase() !== "POST" || !request.url.includes("/api/graphql")) return;
    const form = new URLSearchParams(request.postData ?? "");
    if (form.get("fb_api_req_friendly_name") !== PROFILE_PAGE_QUERY) return;
    const value = toCaptured(form, PROFILE_PAGE_QUERY);
    if (value !== undefined) captured = value;
  });
  try {
    await client.navigate(profileUrl(username), signal);
    for (let attempt = 0; attempt < 60 && captured === undefined; attempt++) {
      await abortableSleep(250, signal);
    }
    if (captured === undefined) {
      throw new InstagramRequestFailure("unrecognized", "Instagram did not issue the profile page query.", "profile.details");
    }
    return captured;
  } finally {
    stop();
  }
}

function pageVariables(session: CapturedQuery, cursor: string | null, first: boolean): Record<string, unknown> {
  const variables: Record<string, unknown> = { ...session.variables };
  delete variables["after"];
  delete variables["before"];
  if (!first && cursor !== null) {
    variables["after"] = cursor;
    if (variables["first"] === undefined) variables["first"] = 24;
  }
  return variables;
}

class AdaptivePacer {
  private readonly base: number;
  private current: number;
  private successes = 0;

  constructor(base: number) {
    this.base = base;
    this.current = base;
  }

  get delay(): number {
    return this.current;
  }

  onRateLimit(retryAfterMs?: number): void {
    this.successes = 0;
    this.current = Math.min(300_000, Math.max(this.current * 2, retryAfterMs ?? 0));
  }

  onSuccess(): void {
    this.successes++;
    if (this.successes >= 20) {
      this.successes = 0;
      this.current = Math.max(this.base, Math.floor(this.current * 0.8));
    }
  }
}

async function retryRateLimit<T>(
  operation: () => Promise<T>,
  pacer: AdaptivePacer,
  retries: number,
  signal: AbortSignal,
  report: (message: string) => void,
): Promise<T> {
  for (let attempt = 0;; attempt++) {
    try {
      const value = await operation();
      pacer.onSuccess();
      return value;
    } catch (error) {
      if (error instanceof InstagramRequestFailure && error.kind === "rate_limit" && attempt < retries) {
        pacer.onRateLimit(error.retryAfterMs);
        report("rate limited; waiting " + Math.round(pacer.delay / 1000) + "s");
        await abortableSleep(pacer.delay, signal);
        continue;
      }
      throw error;
    }
  }
}

async function scanVendorProfiles(
  options: ResearchOptions,
  deps: ResearchDeps,
  vendors: readonly Vendor[],
  pacer: AdaptivePacer,
): Promise<{ readonly added: number; readonly images: number; readonly scanned: number }> {
  const { client, store, signal, report, onImage } = deps;
  const known = new Set(store.loadPosts().map((post) => post.shortcode));
  const pause = (): Promise<void> => abortableSleep(pacer.delay, signal);
  let added = 0;
  let images = 0;
  const targets = vendors.slice(0, options.vendorLimit);

  for (const vendor of targets) {
    if (signal.aborted) break;
    report("vendor feed: @" + vendor.username);
    let session;
    try {
      session = await retryRateLimit(() => client.openProfile(vendor.username, signal), pacer, options.rateLimitRetries, signal, report);
    } catch (error) {
      if (error instanceof InstagramRequestFailure && error.kind !== "unrecognized" && error.kind !== "shape") throw error;
      report("could not open @" + vendor.username + ": " + String(error));
      continue;
    }
    let cursor: string | null = null;
    let fetched = 0;
    while (fetched < options.vendorPosts) {
      if (signal.aborted) break;
      const page = await retryRateLimit(() => client.profilePage(session, cursor, signal), pacer, options.rateLimitRetries, signal, report);
      if (page.posts.length === 0) break;
      for (const raw of page.posts) {
        if (fetched >= options.vendorPosts || signal.aborted) break;
        const parsed = parseTimelineNode(raw, vendor.username, { allowMissingMedia: true });
        if (parsed === null) continue;
        fetched++;
        if (known.has(parsed.shortcode)) continue;
        const refs = parsed.media
          .filter((media) => media.kind === "image")
          .map((media) => ({ url: media.url, width: media.width, height: media.height }));
        if (refs.length === 0) continue;
        const node = raw as Record<string, unknown>;
        const post: ResearchPost = {
          shortcode: parsed.shortcode,
          mediaId: typeof node["pk"] === "string" ? node["pk"] : null,
          author: {
            id: vendor.id,
            username: vendor.username,
            fullName: vendor.fullName,
            isVerified: vendor.details?.isVerified ?? false,
          },
          caption: parsed.caption,
          hashtags: extractHashtags(parsed.caption),
          mentions: extractMentions(parsed.caption),
          takenAt: typeof node["taken_at"] === "number" ? node["taken_at"] : null,
          likeCount: typeof node["like_count"] === "number" ? node["like_count"] : 0,
          commentCount: typeof node["comment_count"] === "number" ? node["comment_count"] : 0,
          postType: refs.length > 1 ? "carousel" : "photo",
          images: refs,
          sourceQuery: "vendor:" + vendor.username,
        };
        const result = await downloadPostImages(post, {
          client,
          store,
          signal,
          maxBytes: options.maxBytes,
          maxImagesPerPost: options.maxImagesPerPost,
          onImage,
        });
        images += result.downloaded;
        store.appendPost(post);
        known.add(post.shortcode);
        added++;
        await pause();
      }
      if (!page.hasNext || page.cursor === null) break;
      cursor = page.cursor;
      await pause();
    }
  }
  return { added, images, scanned: targets.length };
}

export async function runResearch(options: ResearchOptions, deps: ResearchDeps): Promise<ResearchReport> {
  const { client, store, signal, report, onImage } = deps;
  let state: ResearchState = store.loadState();
  if (options.extend) {
    state = {
      ...state,
      queries: Object.fromEntries(Object.entries(state.queries).map(([query, prior]) => [
        query,
        prior.done && prior.cursor !== null ? { ...prior, done: false } : prior,
      ])),
    };
    store.saveState(state);
  }
  const known = new Set(store.loadPosts().map((post) => post.shortcode));
  const pacer = new AdaptivePacer(options.pauseMs);
  const pause = (): Promise<void> => abortableSleep(pacer.delay, signal);
  let images = state.images;
  let skippedVideos = state.skippedVideos;
  let posts = known.size;

  for (const query of options.queries) {
    if (signal.aborted) break;
    const prior = state.queries[query];
    if (prior?.done === true) {
      report("already complete: " + query);
      continue;
    }
    report("searching: " + query);
    let session = await captureKeywordSession(client, query, signal, report);
    let cursor = prior?.cursor ?? null;
    let pageNumber = prior?.pages ?? 0;

    for (;;) {
      if (signal.aborted) break;
      const first = cursor === null;
      let active = first ? session.initial : session.pagination;
      if (active === undefined) {
        report("no pagination query for " + query + "; stopping this query");
        state.queries[query] = { cursor, pages: pageNumber, done: true };
        store.saveState(state);
        break;
      }
      let data: Record<string, unknown>;
      try {
        data = await retryRateLimit(
          () => client.query(active!.docId, pageVariables(active!, cursor, first), active!.friendly, "keyword.search", signal),
          pacer,
          options.rateLimitRetries,
          signal,
          report,
        );
      } catch (error) {
        if (first || !(error instanceof InstagramRequestFailure) || error.kind === "stopped" || error.kind === "rate_limit") throw error;
        report("re-capturing search session for " + query + " after: " + error.message);
        session = await captureKeywordSession(client, query, signal, report);
        active = first ? session.initial : session.pagination;
        if (active === undefined) throw error;
        data = await retryRateLimit(
          () => client.query(active!.docId, pageVariables(active!, cursor, first), active!.friendly, "keyword.search", signal),
          pacer,
          options.rateLimitRetries,
          signal,
          report,
        );
      }
      const page = parseSearchData(data, query);
      if (!page.recognized) {
        throw new InstagramRequestFailure(
          "shape",
          "Instagram keyword search returned no " + SEARCH_CONNECTION_KEY + "; the response shape may have changed. Progress is saved.",
          "keyword.search",
        );
      }
      skippedVideos += page.skippedVideos;
      let fresh = 0;
      for (const post of page.posts) {
        if (known.has(post.shortcode)) continue;
        if (fresh > 0) await pause();
        const result = await downloadPostImages(post, {
          client,
          store,
          signal,
          maxBytes: options.maxBytes,
          maxImagesPerPost: options.maxImagesPerPost,
          onImage,
        });
        images += result.downloaded;
        store.appendPost(post);
        known.add(post.shortcode);
        fresh++;
        posts = known.size;
        if (posts >= options.limitPosts) break;
      }
      pageNumber++;
      const exhausted = !page.hasNext || page.cursor === null || cursor === page.cursor;
      const capped = pageNumber >= options.pagesPerQuery;
      state.queries[query] = { cursor: page.cursor, pages: pageNumber, done: exhausted };
      state.posts = posts;
      state.images = images;
      state.skippedVideos = skippedVideos;
      store.saveState(state);
      report(`${query}: page ${pageNumber} +${fresh} posts, ${posts} total, ${images} images`);
      if (exhausted || capped || posts >= options.limitPosts) break;
      cursor = page.cursor;
      await pause();
    }
    if (posts >= options.limitPosts) break;
  }

  let allPosts: ResearchPost[] = store.loadPosts();
  if (signal.aborted) {
    return {
      posts: allPosts.length,
      images,
      skippedVideos,
      vendors: store.loadVendors().length,
      statePath: store.statePath,
    };
  }

  let vendors: Vendor[] = rankVendors(allPosts, options.limitVendors);
  const mentioned = mentionCandidates(allPosts)
    .filter((candidate) => !vendors.some((vendor) => vendor.username === candidate.username))
    .slice(0, Math.max(10, Math.ceil(options.limitVendors / 2)))
    .map(mentionVendor);
  vendors = [...vendors, ...mentioned].sort((left, right) => right.score - left.score).slice(0, options.limitVendors);

  if (vendors.length > 0 && !signal.aborted) {
    let template = state.profileQuery;
    const enriched: Vendor[] = [];
    for (const vendor of vendors) {
      if (signal.aborted) {
        enriched.push(vendor);
        continue;
      }
      try {
        const session = vendor.id === "" || template === null
          ? await captureProfileSession(client, vendor.username, signal)
          : template;
        if (template === null) {
          template = session;
          state.profileQuery = session;
        }
        const variables = vendor.id === "" ? session.variables : { ...session.variables, id: vendor.id };
        const data = await client.query(session.docId, variables, session.friendly, "profile.details", signal);
        const detail: ProfileDetails | null = parseProfileData(data);
        enriched.push(detail === null ? vendor : withDetails(vendor, detail, allPosts));
      } catch (error) {
        if (error instanceof InstagramRequestFailure) {
          report("profile lookup failed for @" + vendor.username + ": " + error.message);
          if (error.kind !== "unrecognized" && error.kind !== "shape") throw error;
        } else {
          report("profile lookup failed for @" + vendor.username + ": " + String(error));
        }
        enriched.push(vendor);
      }
      await pause();
    }
    vendors = enriched.sort((left, right) => right.score - left.score).slice(0, options.limitVendors);
  }

  if (options.vendorPosts > 0 && vendors.length > 0 && !signal.aborted) {
    const scan = await scanVendorProfiles(options, deps, vendors, pacer);
    images += scan.images;
    report("vendor feeds: " + scan.added + " new posts from " + scan.scanned + " vendors");
    allPosts = store.loadPosts();
  }

  store.writeVendors(vendors);
  state.vendors = vendors.length;
  state.posts = allPosts.length;
  state.images = images;
  store.saveState(state);
  if (existsSync(store.jobPath)) unlinkSync(store.jobPath);

  return { posts: allPosts.length, images, skippedVideos, vendors: vendors.length, statePath: store.statePath };
}

export function parkJob(store: ResearchStore, error: InstagramRequestFailure, postCount: number): void {
  writeAtomic(store.jobPath, JSON.stringify({
    state: "parked",
    reason: error.kind,
    message: error.message,
    operation: error.operation,
    posts: postCount,
    parkedAt: new Date().toISOString(),
  }, null, 2) + "\n");
}

export function appendBacklog(store: ResearchStore, line: string): void {
  appendFileSync(store.root + "/failures.jsonl", line + "\n");
}
