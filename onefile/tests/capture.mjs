import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { promisify } from "node:util";
import { explodeArchive } from "../../onefile-core/src/explode.ts";

const [root, out] = process.argv.slice(2);
const server = createServer((request, response) => {
  switch (request.url) {
    case "/":
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end('<title>Test: 桜</title><script type="module" src="/start.js"></script><img src="/redirect"><img src="/missing">');
      break;
    case "/start.js":
      response.setHeader("Content-Type", "text/javascript");
      response.end('import "./dep.js";');
      break;
    case "/dep.js":
      response.setHeader("Content-Type", "text/javascript");
      response.end('export const value = 42;');
      break;
    case "/redirect":
      response.writeHead(302, { Location: "/logo.svg" }).end();
      break;
    case "/logo.svg":
      response.setHeader("Content-Type", "image/svg+xml");
      response.end('<svg xmlns="http://www.w3.org/2000/svg"/>');
      break;
    default:
      response.writeHead(404).end();
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const url = "http://127.0.0.1:" + server.address().port + "/";
const chrome = spawn(process.env.SHADOWDRIVER_CHROMIUM_BINARY, [
  "--headless", "--no-first-run", "--no-default-browser-check", "--remote-debugging-port=0",
  "--use-mock-keychain", "--password-store=basic",
  "--user-data-dir=" + join(out, "profile"), "about:blank",
], { stdio: ["ignore", "ignore", "pipe"] });
try {
  const endpoint = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Chromium startup timed out")), 15000);
    chrome.stderr.on("data", chunk => {
      const found = /DevTools listening on ws:\/\/127.0.0.1:(\d+)/.exec(chunk.toString());
      if (found) {
        clearTimeout(timer);
        resolve("http://127.0.0.1:" + found[1]);
      }
    });
  });
  for (const portable of [false, true]) {
    const {stdout, stderr} = await promisify(execFile)(join(root, "dl"), [
      "onefile", "save", url, "--out", out, "--cdp-url", endpoint, ...(portable ? ["--portable"] : []),
    ], { timeout: 45000 });
    assert.match(stdout, /Test 桜 \(/);
    assert.ok(stdout.trim().endsWith(portable ? ".portable.html" : ".u.zip.html"));
    assert.match(stderr, /Saved with 1 missing file/);
    const archive = await explodeArchive(Uint8Array.from(await readFile(stdout.trim())));
    assert.equal(archive.metadata.sourceUrl, url);
    assert.deepEqual(archive.metadata.unresolved, [{ url: url + "missing", reason: "HTTP 404 for " + url + "missing." }]);
    assert.deepEqual(archive.files.map(file => file.name).sort(), ["dep.js", "resources/1.svg", "start.js"]);
    assert.match(new TextDecoder().decode(archive.html), /src="resources\/1.svg"/);
    assert.match(new TextDecoder().decode(archive.html), /src="onefile-missing"/);
    assert.equal(new TextDecoder().decode(archive.files.find(file => file.name === "dep.js").data), "export const value = 42;");
  }
} finally {
  server.close();
  if (chrome.exitCode === null && chrome.signalCode === null) {
    const stopped = once(chrome, "exit");
    chrome.kill();
    await stopped;
  }
}
