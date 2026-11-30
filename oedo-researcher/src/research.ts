import { appendFileSync, existsSync, unlinkSync } from "node:fs";
import {
  abortableSleep,
  InstagramRequestFailure,
  type InstagramClient,
} from "../../instagram-client-core/src/index.ts";
import { downloadPostImages } from "./media.ts";
import {
  KEYWORD_INITIAL_QUERY,
  KEYWORD_PAGINATION_QUERY,
  PROFILE_PAGE_QUERY,
  parseProfileData,
  parseSearchData,
  profileUrl,
  searchUrl,
} from "./parse.ts";
import { writeAtomic, type ResearchStore } from "./store.ts";
import type { CapturedQuery, ProfileDetails, ResearchPost, ResearchState, Vendor } from "./types.ts";
import { rankVendors, withDetails } from "./vendors.ts";

export const DEFAULT_QUERIES = [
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
  "antique market japan dealer",
  "oedo antique market 2025",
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
  readonly resume: boolean;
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

export async function runResearch(options: ResearchOptions, deps: ResearchDeps): Promise<ResearchReport> {
  const { client, store, signal, report, onImage } = deps;
  const state: ResearchState = store.loadState();
  const known = new Set(store.loadPosts().map((post) => post.shortcode));
  const pause = (): Promise<void> => abortableSleep(options.pauseMs, signal);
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
    const session = await captureKeywordSession(client, query, signal, report);
    const pagination = session.pagination;
    let cursor = prior?.cursor ?? null;
    let pageNumber = prior?.pages ?? 0;

    for (;;) {
      if (signal.aborted) break;
      const first = cursor === null;
      const active = first ? session.initial : pagination;
      if (active === undefined) {
        report("no pagination query for " + query + "; stopping this query");
        state.queries[query] = { cursor, pages: pageNumber, done: true };
        store.saveState(state);
        break;
      }
      const data = await client.query(
        active.docId,
        pageVariables(active, cursor, first),
        active.friendly,
        "keyword.search",
        signal,
      );
      const page = parseSearchData(data, query);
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
      const done = !page.hasNext || page.cursor === null || cursor === page.cursor
        || posts >= options.limitPosts || pageNumber >= options.pagesPerQuery;
      state.queries[query] = { cursor: page.cursor, pages: pageNumber, done };
      state.posts = posts;
      state.images = images;
      state.skippedVideos = skippedVideos;
      store.saveState(state);
      report(`${query}: page ${pageNumber} +${fresh} posts, ${posts} total, ${images} images`);
      if (done) break;
      cursor = page.cursor;
      await pause();
    }
    if (posts >= options.limitPosts) break;
  }

  const allPosts: ResearchPost[] = store.loadPosts();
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
  if (vendors.length > 0 && !signal.aborted) {
    let template = state.profileQuery;
    if (template === null) {
      template = await captureProfileSession(client, vendors[0]!.username, signal);
      state.profileQuery = template;
    }
    const enriched: Vendor[] = [];
    for (const vendor of vendors) {
      if (signal.aborted) {
        enriched.push(vendor);
        continue;
      }
      try {
        const variables = { ...template.variables, id: vendor.id };
        const data = await client.query(template.docId, variables, template.friendly, "profile.details", signal);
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
    vendors = enriched.sort((left, right) => right.score - left.score);
  }
  store.writeVendors(vendors);
  state.vendors = vendors.length;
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
