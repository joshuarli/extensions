import { Effect } from "effect";
import {
  fetchTimedTranscript,
  type TimedTranscript,
  transcriptSections,
  videoUrl,
} from "../../youtube-transcript-core/src/timed-transcript.ts";
import { formatTimestamp } from "../../youtube-transcript-core/src/transcript.ts";
import { getVideoId } from "../../youtube-transcript-core/src/url.ts";
import type { IngestItem } from "./client.ts";
import { type ImportSource, SourceError } from "./imports.ts";

const VIDEO_ID = /^[\w-]{11}$/u;

export const youtubeHosts: readonly string[] = ["www.youtube.com", "youtube.com", "m.youtube.com", "youtu.be"];

export function youtubeVideoId(url: string): string | undefined {
  if (!URL.canParse(url) || !youtubeHosts.includes(new URL(url).hostname)) return undefined;
  const videoId = getVideoId(url);
  return VIDEO_ID.test(videoId) ? videoId : undefined;
}

export function createYouTubeSource(dependencies: {
  readonly readLanguage: () => Promise<string>;
  readonly now: () => number;
  readonly fetch?: typeof globalThis.fetch;
}): ImportSource {
  return {
    hosts: youtubeHosts,
    read: Effect.fnUntraced(function* (url) {
      const videoId = youtubeVideoId(url.href);
      if (!videoId) {
        return yield* Effect.fail(
          new SourceError({ message: "This YouTube link does not point to a video.", retryable: false }),
        );
      }
      const language = yield* Effect.tryPromise({
          try: dependencies.readLanguage,
          catch: () => new SourceError({ message: "The transcript language cannot be read.", retryable: true }),
        }),
        transcript = yield* fetchTimedTranscript(videoId, language || undefined, dependencies.fetch).pipe(
          Effect.mapError((error) => new SourceError({ message: error.message, retryable: true })),
        );
      return youtubeItem(transcript, dependencies.now());
    }),
  };
}

export function youtubeItem(transcript: TimedTranscript, capturedAtMs: number): IngestItem {
  const { videoId, metadata } = transcript,
    title = metadata.title?.trim() || `YouTube video ${videoId}`,
    facts = [
      `[Watch on YouTube](${videoUrl(videoId)})`,
      ...(metadata.author ? [escapeText(metadata.author)] : []),
      ...(metadata.published ? [escapeText(metadata.published)] : []),
    ],
    blocks = [`# ${escapeText(title)}`, facts.join(" · ")];
  for (const { chapter, paragraphs } of transcriptSections(transcript.segments, transcript.chapters)) {
    if (chapter) {
      blocks.push(`## [${escapeText(chapter.title)}](${videoUrl(videoId, chapter.start)})`);
    }
    for (const { start, text } of paragraphs) {
      blocks.push(`[${formatTimestamp(start)}](${videoUrl(videoId, start)}) ${escapeSpoken(text)}`);
    }
  }
  return {
    source: "youtube",
    externalId: videoId,
    title,
    url: videoUrl(videoId),
    capturedAtMs,
    markdown: `${blocks.join("\n\n")}\n`,
  };
}

function escapeText(text: string): string {
  return text.replaceAll(/\s+/gu, " ").trim().replaceAll(/[\\`*_[\]<]/gu, String.raw`\$&`);
}

/** Leaves cues such as [Music] unescaped, because brackets alone do not make a link. */
function escapeSpoken(text: string): string {
  return text.replaceAll(/[\\`*_<]|\[(?=\[)|\](?=\()/gu, String.raw`\$&`);
}
