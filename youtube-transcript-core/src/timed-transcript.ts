import { Effect } from "effect";
import { pickCaptionTrack } from "./captions.ts";
import { type CaptionFetchError, NoTranscriptError } from "./error.ts";
import { metadataFromPlayer } from "./metadata.ts";
import { extractChapters, groupBySentence, parseCaptionSegments } from "./transcript.ts";
import type { Chapter, PageMetadata, TranscriptSegment } from "./types.ts";
import {
  decodePlayerData,
  fetchCaptionXmlText,
  fetchNextResponse,
  fetchPlayerData,
  getCaptionTracks,
} from "./youtube-api.ts";

export interface TimedTranscript {
  readonly videoId: string;
  readonly metadata: PageMetadata;
  readonly chapters: readonly Chapter[];
  readonly segments: readonly TranscriptSegment[];
}

export interface TranscriptSection {
  readonly chapter: Chapter | undefined;
  readonly paragraphs: readonly TranscriptSegment[];
}

export function videoUrl(videoId: string, seconds?: number): string {
  const url = `https://www.youtube.com/watch?v=${videoId}`;
  return seconds === undefined ? url : `${url}&t=${Math.floor(seconds)}s`;
}

/** Fails when the chapter request fails, so a caller never stores a transcript whose chapters are missing by accident. */
export function fetchTimedTranscript(
  videoId: string,
  language?: string,
  fetchImpl?: typeof globalThis.fetch,
): Effect.Effect<TimedTranscript, NoTranscriptError | CaptionFetchError> {
  return Effect.gen(function* () {
    const source = videoUrl(videoId),
      playerResponse = yield* fetchPlayerData(videoId, language, fetchImpl),
      track = pickCaptionTrack(getCaptionTracks(playerResponse), language, decodePlayerData(playerResponse));
    if (!track?.baseUrl) {
      return yield* Effect.fail(new NoTranscriptError(source, ["caption tracks"], { language }));
    }
    const [xml, next] = yield* Effect.all(
        [
          fetchCaptionXmlText(track.baseUrl, language, fetchImpl),
          fetchNextResponse(videoId, language, fetchImpl),
        ],
        { concurrency: "unbounded" },
      ),
      segments = parseCaptionSegments(xml);
    if (segments.length === 0) {
      return yield* Effect.fail(new NoTranscriptError(source, ["caption text"], { language }));
    }
    return {
      videoId,
      metadata: metadataFromPlayer(playerResponse, source, track.languageCode),
      chapters: extractChapters(next),
      segments,
    };
  });
}

export function transcriptSections(
  segments: readonly TranscriptSegment[],
  chapters: readonly Chapter[],
): TranscriptSection[] {
  const ordered = chapters.toSorted((a, b) => a.start - b.start),
    firstStart = ordered[0]?.start ?? Infinity,
    sections: TranscriptSection[] = [],
    opening = segments.filter((segment) => segment.start < firstStart);
  if (opening.length > 0) {
    sections.push({ chapter: undefined, paragraphs: groupBySentence(opening) });
  }
  ordered.forEach((chapter, index) => {
    const end = ordered[index + 1]?.start ?? Infinity;
    sections.push({
      chapter,
      paragraphs: groupBySentence(
        segments.filter((segment) => segment.start >= chapter.start && segment.start < end),
      ),
    });
  });
  return sections;
}
