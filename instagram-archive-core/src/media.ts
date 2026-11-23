import { spawnSync } from "node:child_process";
import { rename, writeFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { AcquisitionFailure, parseMediaInfo, selectTracks, shortcodeMediaId } from "./parser.ts";
import type { MediaObservation } from "./report.ts";

interface BrowserMedia {
  mediaInfo(id: string): Promise<unknown>;
  parseDash(manifest: string): Promise<Array<{ kind: string; url: string; width: number; height: number; bandwidth: number }>>;
  bytes(url: string): Promise<Buffer>;
  capturedAudio(shortid: string, index: number): Promise<string | null>;
}

export function inspectMedia(path: string, kind: "image" | "video"): MediaObservation {
  const result = spawnSync("ffmpeg", ["-hide_banner", "-threads", "1", "-filter_threads", "1", "-i", path, "-map", "0:v:0", "-frames:v", "1", "-vf", "scale=32:32,format=gray", "-f", "rawvideo", "pipe:1"], { encoding: null, maxBuffer: 2_000_000 });
  if (result.error || result.status !== 0 || result.stdout.length !== 1024) throw new AcquisitionFailure("ffmpeg could not inspect media");
  const info = result.stderr.toString("utf8");
  const video = info.split("\n").find((line) => /Stream #.*Video:/.test(line));
  const dimensions = video?.match(/(?:^|[,\s])(\d{2,5})x(\d{2,5})(?:[,\s\[]|$)/);
  if (!dimensions?.[1] || !dimensions[2]) throw new AcquisitionFailure("ffmpeg did not identify media dimensions");
  const match = info.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const duration = match?.[1] && match[2] && match[3] ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : null;
  return { kind, width: Number(dimensions[1]), height: Number(dimensions[2]), audio: /Stream #.*Audio:/.test(info), duration, identity: result.stdout.toString("base64") };
}

export async function acquirePost(browser: BrowserMedia, shortid: string, out: string): Promise<{ shortid: string; media: MediaObservation[] }> {
  const { post, manifests, hasAudio } = parseMediaInfo(await browser.mediaInfo(shortcodeMediaId(shortid)), shortid);
  const observed: MediaObservation[] = [];
  for (let index = 0; index < post.media.length; index++) {
    const item = post.media[index];
    if (!item) throw new AcquisitionFailure("missing media item");
    const dest = join(out, `${shortid}_${index + 1}.${item.kind === "video" ? "mp4" : "jpg"}`);
    const manifest = manifests[index];
    let identityUrl = item.url;
    if (item.kind === "video" && manifest) {
      const tracks = await browser.parseDash(manifest);
      if (tracks.some((track) => !["video", "audio"].includes(track.kind) || !Number.isFinite(track.width) || !Number.isFinite(track.height) || !Number.isFinite(track.bandwidth))) throw new AcquisitionFailure("unrecognized DASH track");
      const selected = selectTracks(tracks.filter((track) => track.kind === "video"), tracks.filter((track) => track.kind === "audio"));
      identityUrl = selected.video.url;
      const videoPath = `${dest}.video`;
      const audioPath = `${dest}.audio`;
      let videoCreated = false;
      let audioCreated = false;
      try {
        await writeFile(videoPath, await browser.bytes(selected.video.url), { flag: "wx" });
        videoCreated = true;
        await writeFile(audioPath, await browser.bytes(selected.audio.url), { flag: "wx" });
        audioCreated = true;
        const result = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-n", "-i", videoPath, "-i", audioPath, "-map", "0:v:0", "-map", "1:a:0", "-c", "copy", "-f", "mp4", dest], { encoding: "utf8" });
        if (result.error || result.status !== 0) throw new AcquisitionFailure("ffmpeg could not mux media tracks");
      } finally {
        if (videoCreated) await unlink(videoPath);
        if (audioCreated) await unlink(audioPath);
      }
    } else {
      await writeFile(dest, await browser.bytes(item.url), { flag: "wx" });
    }
    let observation = inspectMedia(dest, item.kind);
    if (item.kind === "video" && !observation.audio && hasAudio[index] !== false && !manifest) {
      const audioUrl = await browser.capturedAudio(shortid, index);
      if (!audioUrl) throw new AcquisitionFailure("unrecognized video audio tracks");
      const audioPath = `${dest}.audio`;
      const muxedPath = `${dest}.muxed`;
      let audioCreated = false;
      let muxedCreated = false;
      try {
        await writeFile(audioPath, await browser.bytes(audioUrl), { flag: "wx" });
        audioCreated = true;
        const result = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-n", "-i", dest, "-i", audioPath, "-map", "0:v:0", "-map", "1:a:0", "-c", "copy", "-f", "mp4", muxedPath], { encoding: "utf8" });
        if (result.error || result.status !== 0) throw new AcquisitionFailure("ffmpeg could not mux captured audio");
        muxedCreated = true;
        await rename(muxedPath, dest);
        muxedCreated = false;
      } finally {
        if (audioCreated) await unlink(audioPath);
        if (muxedCreated) await unlink(muxedPath);
      }
      observation = inspectMedia(dest, item.kind);
      if (!observation.audio) throw new AcquisitionFailure("muxed video has no audio");
    }
    try { observation.identity = new URL(identityUrl).pathname.split("/").at(-1) || null; } catch { throw new AcquisitionFailure("unrecognized media identity"); }
    observed.push(observation);
  }
  return { shortid, media: observed };
}
