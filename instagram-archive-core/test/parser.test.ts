import { describe, expect, it } from "vitest";
import { parseProfilePage, selectPost, assertSafeResponse, selectTracks } from "../src/parser.ts";

const image = (url: string, width: number, height: number) => ({ url, width, height });
const post = { code: "abc", media_type: 8, carousel_media: [
  { media_type: 1, image_versions2: { candidates: [image("https://example.test/small", 20, 20), image("https://example.test/large", 100, 100)] } },
  { media_type: 2, video_versions: [image("https://example.test/video", 1080, 1920)] },
] };
const response = (cursor: string | null, next: boolean, edges: unknown[]) => ({ data: { xdt_api__v1__feed__user_timeline_graphql_connection: { edges, page_info: { end_cursor: cursor, has_next_page: next } } } });

describe("Instagram acquisition parsing", () => {
  it("parses GraphQL pages and retains carousel order and the largest image", () => {
    const page = parseProfilePage(response("next", true, [{ node: post }]), null);
    expect(page.cursor).toBe("next");
    expect(page.posts[0]?.media.map((item) => [item.kind, item.url])).toEqual([["image", "https://example.test/large"], ["video", "https://example.test/video"]]);
  });
  it("rejects cursor drift, empty continuing pages and malformed edges", () => {
    expect(() => parseProfilePage(response("same", true, [{ node: post }]), "same")).toThrow();
    expect(() => parseProfilePage(response("next", true, []), null)).toThrow();
    expect(() => parseProfilePage(response(null, false, [{ node: {} }]), null)).toThrow();
  });
  it("rejects carousels with missing items instead of silently changing order", () => {
    expect(() => selectPost({ ...post, carousel_media: [...post.carousel_media, { media_type: 1 }] })).toThrow();
  });
  it("selects the largest video and highest bitrate audio", () => {
    expect(selectTracks([{ url: "v1", width: 720, height: 1280, bandwidth: 10 }, { url: "v2", width: 1080, height: 1920, bandwidth: 5 }], [{ url: "a1", width: 0, height: 0, bandwidth: 10 }, { url: "a2", width: 0, height: 0, bandwidth: 30 }])).toMatchObject({ video: { url: "v2" }, audio: { url: "a2" } });
  });
  it("stops on account warnings, redirects and HTTP errors", () => {
    for (const value of [{ status: 429, url: "https://www.instagram.com/", text: "" }, { status: 200, url: "https://www.instagram.com/accounts/login/", text: "" }, { status: 200, url: "https://www.instagram.com/", text: "We suspect automated behavior on your account" }, { status: 200, url: "https://www.instagram.com/challenge/", text: "" }]) expect(() => assertSafeResponse(value)).toThrow();
  });
});
