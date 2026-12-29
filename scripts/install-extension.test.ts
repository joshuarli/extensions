import { once } from "node:events";
import { createServer } from "node:http";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { execFile, spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("install-extension fallback", () => {
  it("prints manual Load unpacked steps when no browser answers on CDP", () => {
    const result = spawnSync("xsh/run", ["scripts/install-extension.xsh"], {
      encoding: "utf8",
      env: { ...process.env, DL_CDP_URL: "http://127.0.0.1:1" },
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("No browser answering on http://127.0.0.1:1");
    expect(result.stdout).toContain("Load unpacked");
    expect(result.stdout).toContain(resolve("dist/extension-suite"));
  });
});

it.each([false, true])("reports the browser and suite path after install (reloaded=%s)", async reloaded => {
  const root = mkdtempSync(join(tmpdir(), "suite-install-"));
  const server = createServer((req, res) => {
    if (req.url !== "/json/version") res.writeHead(404);
    res.end(JSON.stringify({ Browser: "Test Chromium" }));
  });
  server.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No test port");
    const endpoint = "http://127.0.0.1:" + address.port;
    const entry = join(root, "install-extension.xsh");
    copyFileSync("scripts/install-extension.xsh", entry);
    writeFileSync(join(root, "install-extension.mjs"), `
      import assert from "node:assert/strict";
      assert.equal(process.env.DL_CDP_URL, ${JSON.stringify(endpoint)});
      assert.equal(process.argv[2], ${JSON.stringify(resolve("dist/extension-suite"))});
      console.log(JSON.stringify({ id: "suite-id", reloaded: ${reloaded} }));
    `);
    const result = await promisify(execFile)("xsh/run", [entry], { env: { ...process.env, DL_CDP_URL: endpoint } });
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(`${reloaded ? "Reloaded" : "Loaded"} dl (suite-id) from ${resolve("dist/extension-suite")} in Test Chromium (${endpoint}).\n`);
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});
