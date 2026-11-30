import type { ProfileDetails, ResearchPost, Vendor } from "./types.ts";

const SHOP_TERMS = /\b(antique[s]?|antiquer|dealer|vintage|curio|bric.?a.?brac|gallery|boutique|antique shop|antique store|japanese antiques|fine art|collectibles|old tools|folk craft|mingei)\b/iu;
const SHOP_TERMS_JA = /(骨董|古道具|古物|古美術|アンティーク|骨董品|店主|商い|古書|木工|民芸|茶道具|工芸)/u;
const MARKET_TERMS = /(大江戸骨董市|oedo\s+antique\s+market|oedo\s+market|骨董市)/iu;
const BOOTH = /(?:loc(?:ation)?\s*[:：]?\s*)?([A-Za-z]\s?\d{1,2}\s?[-−–]\s?\d{1,2})/u;

export interface VendorEvidence {
  readonly postCount: number;
  readonly totalLikes: number;
  readonly reasons: readonly string[];
  readonly booths: readonly string[];
  readonly hashtags: readonly string[];
  readonly sampleCaptions: readonly string[];
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

export function collectEvidence(posts: readonly ResearchPost[], username: string): VendorEvidence {
  const own = posts.filter((post) => post.author.username === username);
  const reasons: string[] = [];
  const booths: string[] = [];
  const hashtags: string[] = [];
  const sampleCaptions: string[] = [];
  let shopMentions = 0;
  let marketMentions = 0;
  let japaneseNames = 0;

  for (const post of own) {
    const text = [post.caption ?? "", post.author.fullName ?? ""].join("\n");
    if (SHOP_TERMS.test(text) || SHOP_TERMS_JA.test(text)) shopMentions++;
    if (MARKET_TERMS.test(text)) marketMentions++;
    if (SHOP_TERMS_JA.test(post.author.fullName ?? "")) japaneseNames++;
    for (const hashtag of post.hashtags) hashtags.push(hashtag);
    const booth = BOOTH.exec(text);
    if (booth?.[1]) booths.push(booth[1].replace(/\s/gu, ""));
    if (post.caption !== null && post.caption !== "" && sampleCaptions.length < 3) {
      sampleCaptions.push(post.caption.replace(/\s+/gu, " ").slice(0, 240));
    }
  }

  if (shopMentions > 0) reasons.push(shopMentions + " post(s) mention an antique shop or dealer");
  if (marketMentions > 0) reasons.push(marketMentions + " post(s) reference the Oedo market");
  if (japaneseNames > 0) reasons.push("display name uses a Japanese trade name");
  if (own.length >= 2) reasons.push(own.length + " posts in the research set");
  if (booths.length > 0) reasons.push("lists a stall number: " + unique(booths).slice(0, 3).join(", "));

  return {
    postCount: own.length,
    totalLikes: own.reduce((sum, post) => sum + post.likeCount, 0),
    reasons,
    booths: unique(booths),
    hashtags: unique(hashtags).slice(0, 12),
    sampleCaptions,
  };
}

export function scoreEvidence(evidence: VendorEvidence, details: ProfileDetails | null): number {
  let score = 0;
  score += Math.min(evidence.postCount, 20) * 4;
  score += Math.min(evidence.totalLikes / 500, 20);
  for (const reason of evidence.reasons) {
    if (reason.includes("antique shop") || reason.includes("Japanese trade name")) score += 12;
    else if (reason.includes("Oedo market")) score += 6;
    else if (reason.includes("stall number")) score += 8;
    else score += 3;
  }
  if (details !== null) {
    const text = [details.biography ?? "", details.category ?? "", details.fullName ?? ""].join("\n");
    if (SHOP_TERMS.test(text) || SHOP_TERMS_JA.test(text)) score += 14;
    if (details.externalUrl !== null && details.externalUrl !== "") score += 10;
    if (details.isBusiness) score += 6;
    if (details.isVerified) score += 4;
    score += Math.min(details.followerCount / 1000, 10);
    if (details.address !== null || details.city !== null) score += 4;
  }
  return Math.round(score * 10) / 10;
}

export function rankVendors(posts: readonly ResearchPost[], limit: number): Vendor[] {
  const authors = new Map<string, ResearchPost>();
  for (const post of posts) {
    if (!authors.has(post.author.username)) authors.set(post.author.username, post);
  }
  const vendors: Vendor[] = [];
  for (const [username, first] of authors) {
    const evidence = collectEvidence(posts, username);
    if (evidence.reasons.length === 0) continue;
    vendors.push({
      username,
      id: first.author.id,
      fullName: first.author.fullName,
      score: scoreEvidence(evidence, null),
      reasons: evidence.reasons,
      postCount: evidence.postCount,
      totalLikes: evidence.totalLikes,
      sampleCaptions: evidence.sampleCaptions,
      booths: evidence.booths,
      hashtags: evidence.hashtags,
      details: null,
    });
  }
  return vendors.sort((left, right) => right.score - left.score || right.postCount - left.postCount).slice(0, limit);
}

export function withDetails(vendor: Vendor, details: ProfileDetails, posts: readonly ResearchPost[]): Vendor {
  const evidence = collectEvidence(posts, vendor.username);
  const reasons = [...vendor.reasons];
  const text = [details.biography ?? "", details.category ?? ""].join("\n");
  if (SHOP_TERMS.test(text) || SHOP_TERMS_JA.test(text)) reasons.push("profile bio describes an antique business");
  if (details.externalUrl) reasons.push("publishes a website: " + details.externalUrl);
  if (details.isBusiness) reasons.push("business account");
  return {
    ...vendor,
    fullName: details.fullName ?? vendor.fullName,
    score: Math.max(vendor.score, scoreEvidence(evidence, details)),
    reasons: unique(reasons),
    details,
  };
}

export interface MentionCandidate {
  readonly username: string;
  readonly count: number;
  readonly captions: readonly string[];
}

export function mentionCandidates(posts: readonly ResearchPost[], minimum = 2): MentionCandidate[] {
  const counts = new Map<string, { count: number; captions: string[] }>();
  for (const post of posts) {
    if (post.caption === null) continue;
    for (const username of post.mentions) {
      if (username === post.author.username) continue;
      const entry = counts.get(username) ?? { count: 0, captions: [] };
      entry.count++;
      if (entry.captions.length < 3) entry.captions.push(post.caption.replace(/\s+/gu, " ").slice(0, 200));
      counts.set(username, entry);
    }
  }
  return [...counts.entries()]
    .filter(([, entry]) => entry.count >= minimum)
    .map(([username, entry]) => ({ username, count: entry.count, captions: entry.captions }))
    .sort((left, right) => right.count - left.count);
}

export function mentionVendor(candidate: MentionCandidate): Vendor {
  return {
    username: candidate.username,
    id: "",
    fullName: null,
    score: Math.min(candidate.count * 9, 90),
    reasons: ["mentioned in " + candidate.count + " market caption(s)"],
    postCount: 0,
    totalLikes: 0,
    sampleCaptions: candidate.captions,
    booths: [],
    hashtags: [],
    details: null,
  };
}
