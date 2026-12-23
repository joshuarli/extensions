import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { Schema } from "effect";

const videoId = "UH6HCSNs7Os",
  fixture = (name: string) =>
    new URL(`../../extension-youtube-transcript/test/fixtures/${videoId}-${name}`, import.meta.url),
  InnertubeSchema = Schema.Struct({
    playerResponse: Schema.Unknown,
    nextResponse: Schema.Record(Schema.String, Schema.Unknown),
  });

/** The recorded video has no chapters, so these two are added to its recorded response. */
export const addedChapters = [
  { title: "La pâte", start: 0 },
  { title: "Le four", start: 571 },
];

export const recordedVideo = {
  videoId,
  captionXml: readFileSync(fixture("caption.xml"), "utf8"),
  ...Schema.decodeUnknownSync(InnertubeSchema)(
    JSON.parse(gunzipSync(readFileSync(fixture("innertube.json.gz"))).toString("utf8")),
  ),
};

const addedChapterRenderers = addedChapters.map(({ title, start }) => ({
  chapterRenderer: { title: { simpleText: title }, timeRangeStartMillis: start * 1000 },
}));

/** The recorded answer to a YouTube request, or undefined for a request the recording does not cover. */
export function recordedAnswer(url: string): { contentType: string; body: string } | undefined {
  const { hostname, pathname } = new URL(url);
  if (hostname !== "www.youtube.com") return undefined;
  switch (pathname) {
    case "/youtubei/v1/player":
      return { contentType: "application/json", body: JSON.stringify(recordedVideo.playerResponse) };
    case "/youtubei/v1/next":
      return { contentType: "application/json", body: JSON.stringify({ ...recordedVideo.nextResponse, chapters: addedChapterRenderers }) };
    case "/api/timedtext":
      return { contentType: "text/xml", body: recordedVideo.captionXml };
    default:
      return undefined;
  }
}
