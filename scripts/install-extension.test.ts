import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("install-extension fallback", () => {
  it("prints manual Load unpacked steps when no browser answers on CDP", () => {
    const result = spawnSync(process.execPath, ["scripts/install-extension.mjs"], {
      encoding: "utf8",
      env: { ...process.env, DL_CDP_URL: "http://127.0.0.1:1" },
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("No browser answering on http://127.0.0.1:1");
    expect(result.stdout).toContain("Load unpacked");
    expect(result.stdout).toContain(resolve("dist/extension-suite"));
  });
});
