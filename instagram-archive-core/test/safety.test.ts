import { expect, it } from "vitest";
import { SafetyGate, permitsRequest } from "../src/safety.ts";

it("allows read queries but refuses likes, follows, comments and saved mutations", () => {
  expect(permitsRequest("POST", "/api/graphql", "PolarisProfilePostsQuery")).toBe(true);
  for (const name of ["PolarisLikeMutation", "PolarisFollowMutation", "PolarisCommentMutation", "PolarisSaveMutation", "PolarisUnsaveMutation"]) expect(permitsRequest("POST", "/api/graphql", name)).toBe(false);
  for (const path of ["/api/v1/media/1/like/", "/api/v1/friendships/1/follow/", "/api/v1/media/1/save/", "/api/v1/media/1/unsave/", "/api/v1/media/1/comment/"]) expect(permitsRequest("GET", path, "")).toBe(false);
  expect(permitsRequest("GET", "/saved/all-posts/", "")).toBe(true);
});

it("latches a rate limit and rejects all subsequent work", () => {
  const gate = new SafetyGate();
  gate.observe(429, "https://www.instagram.com/api/graphql", "");
  expect(() => gate.check()).toThrow(/429/);
  gate.observe(200, "https://www.instagram.com/", "");
  expect(() => gate.check()).toThrow(/429/);
});

it("latches login and checkpoint redirects", () => {
  for (const target of ["/accounts/login/", "/challenge/abc", "/checkpoint/"]) {
    const gate = new SafetyGate();
    gate.observe(302, "https://www.instagram.com/", target);
    expect(() => gate.check()).toThrow(/challenge/);
  }
});

it("interrupts a pending operation when a rate limit arrives", async () => {
  const gate = new SafetyGate();
  const waiting = gate.guard(new Promise<never>(() => {}));
  gate.observe(429, "https://www.instagram.com/", "");
  await expect(waiting).rejects.toThrow(/429/);
});
