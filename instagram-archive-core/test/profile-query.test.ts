import { afterEach, expect, it, vi } from "vitest";
import { capturedProfileQuery, profileReplayVariables, replayProfileQuery } from "../src/profile-query.ts";
import { graphQLErrorDetail } from "../src/parser.ts";

afterEach(() => vi.unstubAllGlobals());

it("replays the captured profile query in page context with ig's request fields", async () => {
  const variables = { username: "alice", first: 12, after: "old", before: "old", include_reels: true };
  const body = new URLSearchParams({ fb_api_req_friendly_name: "PolarisProfilePostsQuery", doc_id: "12345", variables: JSON.stringify(variables) }).toString();
  const captured = capturedProfileQuery(body);
  const fetch = vi.fn(async () => ({ status: 200, url: "https://www.instagram.com/api/graphql", text: async () => "{}" }));
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("document", { cookie: "csrftoken=syntheticcsrf" });
  vi.stubGlobal("require", (name: string) => ({ token: name === "LSD" ? "syntheticlsd" : "syntheticdtsg" }));
  await replayProfileQuery({ docId: captured.docId, variables: profileReplayVariables(captured.variables, "alice", "next") });
  expect(fetch).toHaveBeenCalledOnce();
  const [path, options] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe("/api/graphql");
  expect(options).toMatchObject({ method: "POST", credentials: "include", headers: { "Content-Type": "application/x-www-form-urlencoded", "X-CSRFToken": "syntheticcsrf", "X-FB-Friendly-Name": "PolarisProfilePostsQuery", "X-FB-LSD": "syntheticlsd", "X-IG-App-ID": "936619743392459", "X-ASBD-ID": "359341" } });
  expect(Object.fromEntries(options.body as URLSearchParams)).toEqual({ doc_id: "12345", variables: JSON.stringify({ username: "alice", first: 12, include_reels: true, after: "next" }), fb_api_caller_class: "RelayModern", fb_api_req_friendly_name: "PolarisProfilePostsQuery", server_timestamps: "true", fb_dtsg: "syntheticdtsg", lsd: "syntheticlsd" });
  expect(profileReplayVariables(captured.variables, "alice", null)).toEqual({ username: "alice", first: 12, include_reels: true });
});

it("reports GraphQL messages and codes without sensitive values", () => {
  expect(graphQLErrorDetail({ errors: [{ message: "Query failed for user 123456", code: 42 }, { message: "token secretvalue", extensions: { code: "DENIED" } }] })).toBe("profile GraphQL returned errors: Query failed for user [redacted] (code: 42); sensitive message redacted (code: DENIED)");
});
