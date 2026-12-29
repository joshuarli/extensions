import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import { fetchVideoTranscript, markdownTranscript } from "../../youtube-transcript-core/src/index.ts";

const player = await readFile(new URL("../fixtures/player.json", import.meta.url), "utf8");
const captions = await readFile(new URL("../fixtures/caption.xml", import.meta.url), "utf8");
const result = await Effect.runPromise(fetchVideoTranscript({
  url: "https://youtu.be/id",
  language: "fr",
  fetchImpl: async (input) => {
    const path = new URL(String(input)).pathname;
    if (path === "/youtubei/v1/player") return new Response(player);
    if (path === "/youtubei/v1/next") return new Response("{}");
    assert.equal(path, "/api/timedtext");
    return new Response(captions);
  },
}));
const directory = process.argv[2];
assert.ok(directory);
const output = (name: string) => readFile(join(directory, name), "utf8");
assert.equal(await output("markdown"), markdownTranscript(result));
assert.equal(await output("srt"), result.transcript.srt);
assert.deepEqual(JSON.parse(await output("json")), JSON.parse(JSON.stringify(result)));
