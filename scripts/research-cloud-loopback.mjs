import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, mkdtempSync, openSync, readFileSync, readlinkSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const image = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOwbvoGAAKvAbS3T615AAAAAElFTkSuQmCC",
  "base64",
);
const page = `<!doctype html><meta charset="utf-8"><title>Research Cloud loopback</title>
<img id="fixture" src="/image.png" alt="loopback pixel">
<script>
  globalThis.fixtureProof = (async () => {
    const image = document.querySelector('#fixture');
    await image.decode();
    const response = await fetch(image.src);
    if (!response.ok) throw new Error('fixture image request failed');
    const digest = await crypto.subtle.digest('SHA-256', await response.arrayBuffer());
    return {
      result: [2, 3, 5].reduce((sum, n) => sum + n, 0),
      width: image.naturalWidth, height: image.naturalHeight,
      sha256: Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join(''),
    };
  })();
</script>`;

function fixtureServer() {
  return createServer((request, response) => {
    response.setHeader("Cache-Control", "no-store");
    if (request.method === "GET" && request.url === "/") {
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'unsafe-inline'");
      response.end(page);
    } else if (request.method === "GET" && request.url === "/image.png") {
      response.setHeader("Content-Type", "image/png");
      response.end(image);
    } else {
      response.writeHead(404).end();
    }
  });
}

function pipeCdp(child) {
  const input = child.stdio[3];
  input.on("error", () => {}); // A failed launch is reported by the child's exit and stderr.
  const output = child.stdio[4].setEncoding("utf8")[Symbol.asyncIterator]();
  let id = 0;
  let buffer = "";

  function send(method, params = {}, sessionId) {
    id += 1;
    input.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
    return id;
  }

  async function call(method, params, sessionId) {
    const request = send(method, params, sessionId);
    while (true) {
      const boundary = buffer.indexOf("\0");
      if (boundary === -1) {
        const chunk = await output.next();
        assert(!chunk.done, `browser closed its CDP pipe waiting for ${method}`);
        buffer += chunk.value;
        assert(buffer.length <= 1024 * 1024, "CDP message exceeded 1 MiB");
        continue;
      }
      const reply = JSON.parse(buffer.slice(0, boundary));
      buffer = buffer.slice(boundary + 1);
      if (reply.id !== request) continue;
      assert(!reply.error, `${method}: ${reply.error?.message}`);
      return reply.result;
    }
  }

  return { call, send };
}

function rendererStatus(pid) {
  const status = readFileSync(`/proc/${pid}/status`, "utf8");
  assert.match(status, /^NoNewPrivs:\s+1$/m, `renderer ${pid} lacks NoNewPrivs`);
  assert.match(status, /^Seccomp:\s+2$/m, `renderer ${pid} lacks seccomp filtering`);
  assert.match(status, /^NSpid:[ \t]+\d+[ \t]+\d+/m, `renderer ${pid} lacks a nested PID namespace`);
}

function signalGroup(pid, signal = 0) {
  if (!pid) return false;
  try {
    process.kill(-pid, signal);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
}

const [root, cache, version, product] = process.argv.slice(2);
assert(process.getuid() !== 0, "the browser check requires a non-root worker");
const launcher = join(root, "helium-wrapper");
const executable = join(root, "helium");
const scratch = mkdtempSync(join(cache, ".check."));
const env = { PATH: "/usr/bin:/bin", HOME: scratch, XDG_CONFIG_HOME: scratch, XDG_CACHE_HOME: scratch, LANG: "C" };
const server = fixtureServer();
const stderr = join(scratch, "browser.stderr");
const abort = new AbortController();
const interrupted = new Promise((_, reject) => {
  abort.signal.addEventListener("abort", () => reject(abort.signal.reason), { once: true });
});
for (const signal of ["HUP", "INT", "TERM"]) {
  process.once(`SIG${signal}`, () => abort.abort(new Error(`interrupted by SIG${signal}`)));
}
const deadline = setTimeout(() => abort.abort(new Error("loopback CDP check exceeded 30 seconds")), 30_000);
let child;
let exited;

async function check() {
  const reported = spawnSync(launcher, ["--version"], { env, encoding: "utf8", timeout: 5_000 });
  if (reported.error) throw reported.error;
  assert.equal(reported.status, 0, `owned launcher --version failed: ${reported.stderr.trim()}`);
  assert.equal(reported.stdout.trim(), version);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  abort.signal.throwIfAborted();
  const url = `http://127.0.0.1:${server.address().port}/`;
  const fd = openSync(stderr, "wx", 0o600);
  try {
    child = spawn(launcher, [
      "--headless=new", "--remote-debugging-pipe", `--user-data-dir=${join(scratch, "profile")}`,
      "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
      "--disable-component-update", "--no-proxy-server",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "about:blank",
    ], { env, detached: true, stdio: ["ignore", "ignore", fd, "pipe", "pipe"] });
    exited = new Promise(resolve => {
      child.once("error", error => resolve({ error }));
      child.once("exit", (code, signal) => resolve({ code, signal }));
    });
  } finally {
    closeSync(fd);
  }

  const cdp = pipeCdp(child);
  const identity = await cdp.call("Browser.getVersion");
  assert.equal(identity.product, product);
  assert.equal(readlinkSync(`/proc/${child.pid}/exe`), executable);
  const { targetId } = await cdp.call("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.call("Target.attachToTarget", { targetId, flatten: true });
  const navigation = await cdp.call("Page.navigate", { url }, sessionId);
  assert(!navigation.errorText, navigation.errorText);
  while (true) {
    const ready = await cdp.call("Runtime.evaluate", {
      expression: `location.href === ${JSON.stringify(url)} && Boolean(globalThis.fixtureProof)`,
      returnByValue: true,
    }, sessionId);
    if (ready.result?.value === true) break;
    await sleep(25, undefined, { signal: abort.signal });
  }
  const proof = await cdp.call("Runtime.evaluate", {
    expression: "globalThis.fixtureProof", awaitPromise: true, returnByValue: true,
  }, sessionId);
  assert(!proof.exceptionDetails, "fixture JavaScript threw an exception");
  const imageHash = createHash("sha256").update(image).digest("hex");
  assert.deepEqual(proof.result.value, { result: 10, width: 1, height: 1, sha256: imageHash });

  const { processInfo } = await cdp.call("SystemInfo.getProcessInfo");
  const renderers = processInfo.filter(process => process.type === "renderer");
  assert(renderers.length > 0, "no live page renderer to check");
  for (const renderer of renderers) rendererStatus(renderer.id);

  cdp.send("Browser.close");
  assert.deepEqual(await exited, { code: 0, signal: null }, "browser did not exit cleanly");
  const closeBy = Date.now() + 2000;
  while (signalGroup(child.pid) && Date.now() < closeBy) await sleep(25);
  assert(!signalGroup(child.pid), "browser process group survived Browser.close");
  return { launcher, executable, product, renderers: renderers.length, imageSha256: imageHash, cleanExit: true };
}

try {
  const result = await Promise.race([check(), interrupted]);
  console.log(JSON.stringify(result));
} catch (error) {
  console.error(`research-cloud: ${error.message}`);
  if (child) console.error(readFileSync(stderr, "utf8").trim());
  process.exitCode = 1;
} finally {
  clearTimeout(deadline);
  signalGroup(child?.pid, "SIGKILL");
  if (exited) await exited;
  server.close();
  server.closeAllConnections();
  rmSync(scratch, { recursive: true, force: true });
}
