import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { promisify } from "node:util";

const directory = process.argv[2];
const fixture = (name, source) => writeFile(join(directory, name), "#!/bin/sh\n" + source + "\n", { mode: 0o700 });
const token = join(directory, "token");
await writeFile(token, "tansu_fixture\n", { mode: 0o600 });
await fixture("uname", "echo Darwin");
await fixture("cwebp", "exit 0");
const notes = ["Trip", "Secret", "Unreadable", "Trash"].map((name, index) => ({
  id: String(index), name, folder: index === 3 ? "Recently Deleted" : "Notes", locked: index === 1,
  createdMs: 1609459200000, modifiedMs: 1609545600000,
}));
const content = {
  html: '<div>Trip</div><div>Day one</div><div><img src="data:image/webp;base64,YWJj"></div><div><img src="cid:bad"></div>',
  attachments: [{name: "IMG_1.HEIC", url: null}, {name: "plan.pdf", url: null}, {name: "Hotel", url: "https://hotel.example/"}],
};
await fixture("osascript", `case "$5" in
  "") echo '${JSON.stringify(notes)}' ;;
  0) printf '%s\\n' '${JSON.stringify(content)}' ;;
  2) echo 'read refused (-1743)' >&2; exit 1 ;;
  *) exit 3 ;;
esac`);
const invoke = async (...args) => {
  try {
    const result = await promisify(execFile)(process.env.DL_XSH, ["main.xsh", "--", ...args], {
      env: { ...process.env, TZ: "UTC", PATH: directory }, timeout: 15000,
    });
    return { ...result, code: 0 };
  } catch (error) {
    if (typeof error.code !== "number") throw error;
    return error;
  }
};
const list = await invoke("--list");
assert.equal(list.code, 0, list.stderr);
assert.equal(list.stdout, "3\tNotes (1 locked)\n");
assert.equal((await invoke("--list", "--folder", "Recently Deleted")).stdout, "1\tRecently Deleted\n");
const saved = [];
let status = 200;
let batches;
const service = createServer(async (request, response) => {
  assert.equal(request.headers.authorization, "Bearer tansu_fixture");
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const reply = (value) => response.end(JSON.stringify(value));
  switch (request.url) {
    case "/api/v2/client":
      return reply({ name: "fixture", vaultName: "local", scopes: ["save", "import"] });
    case "/api/v2/client/items/known":
      if (batches) {
        const { externalIds } = JSON.parse(body);
        batches.push(externalIds.length);
        return reply({ externalIds });
      }
      assert.deepEqual(JSON.parse(body), { source: "apple-notes", externalIds: ["0", "2"] });
      return reply({ externalIds: saved.map((item) => item.externalId) });
    case "/api/v2/client/images":
      assert.equal(request.headers["content-type"], "image/webp");
      assert.equal(body.toString(), "abc");
      return reply({ markdown: "![[copied.webp]]" });
    case "/api/v2/client/items":
      response.statusCode = status;
      if (status === 200) saved.push(...JSON.parse(body).items);
      return reply({ results: [{kind: "created", noteId: "n", path: "n.md"}] });
    default: assert.fail("unexpected endpoint");
  }
});
service.listen(0, "127.0.0.1");
await once(service, "listening");
try {
  const run = () => invoke("--server", "http://127.0.0.1:" + service.address().port, "--token-file", token);
  const first = await run();
  assert.equal(first.code, 1, first.stderr);
  assert.match(first.stdout, /Imported: 1\nImported before: 0\nLocked, not imported: 1\n  Secret\nProblems: 2/u);
  assert.match(first.stdout, /Automation/u);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].markdown, "# Trip\n\nApple Notes · Notes · created 2021-01-01 · edited 2021-01-02\n\nDay one\n![[copied.webp]]\n*This picture is only in Apple Notes.*\n\nAttachments:\n\n- plan.pdf (only in Apple Notes)\n- [Hotel](<https://hotel.example/>)\n");
  const resumed = await run();
  assert.match(resumed.stdout, /Imported: 0\nImported before: 1/u);
  assert.equal(saved.length, 1);
  saved.length = 0;
  status = 413;
  assert.match((await run()).stdout, /Trip: Tansu answered with HTTP 413/u);
  status = 503;
  const stopped = await run();
  assert.equal(stopped.code, 1);
  assert.match(stopped.stderr, /HTTP 503/u);
  assert.equal(stopped.stdout, "");
  assert.ok(!stopped.stderr.includes("tansu_fixture"));
  const many = Array.from({ length: 101 }, (_, index) => ({ ...notes[0], id: String(index) }));
  await fixture("osascript", `printf '%s\n' '${JSON.stringify(many)}'`);
  batches = [];
  const complete = await run();
  assert.equal(complete.code, 0, complete.stderr);
  assert.equal(complete.stdout, "Imported: 0\nImported before: 101\n");
  assert.deepEqual(batches, [100, 1]);
} finally {
  service.close();
}
