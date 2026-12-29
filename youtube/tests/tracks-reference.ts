import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pickCaptionTrack } from "../../youtube-transcript-core/src/captions.ts";
import type { CaptionTrack, YouTubePlayerData } from "../../youtube-transcript-core/src/types.ts";

const cases = JSON.parse(readFileSync(new URL("../fixtures/tracks.json", import.meta.url), "utf8")) as {
  player: YouTubePlayerData & { captions: { playerCaptionsTracklistRenderer: { captionTracks: CaptionTrack[] } } };
  language: string | null;
  expected: CaptionTrack | null;
}[];
for (const row of cases) {
  assert.deepEqual(pickCaptionTrack(row.player.captions.playerCaptionsTracklistRenderer.captionTracks, row.language ?? undefined, row.player) ?? null, row.expected);
}
