import { Effect } from "effect";
import { expect, test } from "vitest";
import { parseCaptionSegments } from "../../youtube-transcript-core/src/transcript.ts";
import { createYouTubeSource, youtubeItem, youtubeVideoId } from "../src/youtube-source.ts";
import { recordedAnswer, recordedVideo } from "./fixture.ts";

function source(answer: (url: string) => Response) {
  return createYouTubeSource({
    readLanguage: async () => "",
    now: () => 1_700_000_000_000,
    fetch: async (input) => answer(input instanceof Request ? input.url : String(input)),
  });
}

function recorded(url: string): Response {
  const answer = recordedAnswer(url);
  return answer ? new Response(answer.body) : new Response("", { status: 404 });
}

const watch = new URL(`https://youtu.be/${recordedVideo.videoId}?si=tracking`);

test("a video becomes one note that keeps every spoken word in order", async () => {
  const item = await Effect.runPromise(source(recorded).read(watch));
  expect(item).toMatchObject({
    source: "youtube",
    externalId: recordedVideo.videoId,
    url: `https://www.youtube.com/watch?v=${recordedVideo.videoId}`,
    capturedAtMs: 1_700_000_000_000,
  });
  const spoken = item.markdown
    .split("\n\n")
    .filter((block) => /^\[[\d:]+\]\(/u.test(block))
    .map((block) => block.slice(block.indexOf(") ") + 2).replaceAll(/\\(?=[\\`*_<[\]])/gu, "").trim())
    .join(" ");
  expect(spoken).toBe(parseCaptionSegments(recordedVideo.captionXml).map(({ text }) => text).join(" "));
});

test("words land under the chapter they were spoken in", () => {
  const { markdown } = youtubeItem(
    {
      videoId: "abcdefghijk",
      metadata: { title: "Salmon [guide]", author: "A_B", published: "2026-01-02" },
      chapters: [{ title: "Wild *vs* farmed", start: 65.4 }, { title: "Empty", start: 200 }],
      segments: [
        { start: 0, text: "[Music] hello" },
        { start: 64, text: "still the opening\n[ref]: https://example.com\n# [x][ref]" },
        { start: 66, text: ">> a <b> [link](x)" },
      ],
    },
    0,
  );
  expect(markdown).toBe(
    [
      "# Salmon \\[guide\\]",
      "[Watch on YouTube](https://www.youtube.com/watch?v=abcdefghijk) · A\\_B · 2026-01-02",
      "[0:00](https://www.youtube.com/watch?v=abcdefghijk&t=0s) [Music] hello",
      "[1:04](https://www.youtube.com/watch?v=abcdefghijk&t=64s) still the opening [ref\\]: https://example.com # [x\\][ref]",
      "## [Wild \\*vs\\* farmed](https://www.youtube.com/watch?v=abcdefghijk&t=65s)",
      "[1:06](https://www.youtube.com/watch?v=abcdefghijk&t=66s) >> a \\<b> [link\\](x)",
      "## [Empty](https://www.youtube.com/watch?v=abcdefghijk&t=200s)",
      "",
    ].join("\n\n").replace(/\n\n$/u, "\n"),
  );
});

test("a failed chapter request is retried instead of losing the chapters", async () => {
  const read = source((url) => url.includes("/next") ? new Response("", { status: 503 }) : recorded(url)).read(watch);
  expect(await Effect.runPromise(Effect.flip(read))).toMatchObject({ _tag: "SourceError", retryable: true });
});

test("a link that is not a video fails for good", async () => {
  const read = source(recorded).read(new URL("https://www.youtube.com/@channel"));
  expect(await Effect.runPromise(Effect.flip(read))).toMatchObject({ _tag: "SourceError", retryable: false });
});

test("recognizes video links only on YouTube hosts", () => {
  expect(youtubeVideoId("https://m.youtube.com/watch?v=abcdefghijk&t=3")).toBe("abcdefghijk");
  expect(youtubeVideoId("https://www.youtube.com/shorts/abcdefghijk")).toBe("abcdefghijk");
  for (const url of ["https://evil.example/watch?v=abcdefghijk", "https://www.youtube.com/watch?v=../../x", "nonsense"]) {
    expect(youtubeVideoId(url)).toBeUndefined();
  }
});
