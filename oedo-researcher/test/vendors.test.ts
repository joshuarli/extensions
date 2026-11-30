import { describe, expect, it } from "vitest";
import type { ResearchPost } from "../src/types.ts";
import { collectEvidence, mentionCandidates, mentionVendor, rankVendors, withDetails } from "../src/vendors.ts";

function post(username: string, fullName: string, caption: string, likes: number, code: string): ResearchPost {
  return {
    shortcode: code,
    mediaId: code,
    author: { id: code, username, fullName, isVerified: false },
    caption,
    hashtags: [...caption.matchAll(/#([A-Za-z0-9_\u3000-\u9fff]+)/gu)].map((match) => match[1]!),
    mentions: [...caption.matchAll(/@([A-Za-z0-9_.]+)/gu)].map((match) => match[1]!),
    takenAt: null,
    likeCount: likes,
    commentCount: 0,
    postType: "photo",
    images: [{ url: "https://example.com/" + code + ".jpg", width: 1000, height: 1000 }],
    sourceQuery: "oedo antique market",
  };
}

const posts: ResearchPost[] = [
  post("shop_a", "TANKYODO 骨董", "Oedo Antique Market. Loc. B2-7 Japanese antiques #骨董", 5000, "a1"),
  post("shop_a", "TANKYODO 骨董", "Antique dealer at 大江戸骨董市, stall B2-7", 3000, "a2"),
  post("fan", "Jane", "Beautiful stalls at the Oedo Antique Market!", 9000, "b1"),
  post("shop_b", "古道具 吉川", "#吉川古道具 12/13 大江戸骨董市 Loc. B2-7 古道具", 200, "c1"),
  post("random", "John", "Just a photo of my dog", 1, "d1"),
];

describe("vendor ranking", () => {
  it("prefers repeat antique dealers over one-off visitors", () => {
    const vendors = rankVendors(posts, 5);
    expect(vendors.map((vendor) => vendor.username)).toEqual(["shop_a", "shop_b", "fan"]);
    expect(vendors[0]!.postCount).toBe(2);
    expect(vendors[0]!.booths).toContain("B2-7");
    expect(vendors[0]!.reasons.join(" ")).toContain("antique shop");
  });

  it("surfaces shops mentioned repeatedly in captions", () => {
    const tagged: ResearchPost[] = [
      post("fan1", "Fan", "Great stall from @shop_c at the Oedo Antique Market", 10, "m1"),
      post("fan2", "Fan", "Loved @shop_c antiques 大江戸骨董市", 10, "m2"),
      post("fan3", "Fan", "met @shop_c again", 10, "m3"),
      post("fan4", "Fan", "one mention @other", 10, "m4"),
    ];
    const candidates = mentionCandidates(tagged, 2);
    expect(candidates.map((candidate) => candidate.username)).toEqual(["shop_c"]);
    expect(mentionVendor(candidates[0]!).reasons[0]).toContain("3 market caption");
  });

  it("raises the score when a profile has a business website", () => {
    const evidence = collectEvidence(posts, "shop_b");
    const before = rankVendors(posts, 5).find((vendor) => vendor.username === "shop_b")!;
    const after = withDetails(before, {
      id: "c1",
      username: "shop_b",
      fullName: "吉川古道具",
      biography: "Antique shop in Tokyo 骨董",
      externalUrl: "https://example.jp/shop",
      category: "Antique Store",
      isBusiness: true,
      isVerified: false,
      followerCount: 2000,
      city: "Tokyo",
      address: "Tokyo",
    }, posts);
    expect(after.score).toBeGreaterThan(before.score);
    expect(evidence.reasons.length).toBeGreaterThan(0);
    expect(after.reasons.join(" ")).toContain("website");
  });
});
