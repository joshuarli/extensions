import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dataUrlToWebp } from "../reference/macos/webp.ts";

const canConvert = process.platform === "darwin" && spawnSync("cwebp", ["-version"]).status === 0,
  /** Four pixels wide and two high, stored on its side the way a phone stores a portrait photo. */
  SIDEWAYS_JPEG = "/9j/4QAiRXhpZgAATU0AKgAAAAgAAQESAAMAAAABAAYAAAAAAAD/wAARCAACAAQDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9sAQwACAgICAgIDAgIDBQMDAwUGBQUFBQYIBgYGBgYICggICAgICAoKCgoKCgoKDAwMDAwMDg4ODg4PDw8PDw8PDw8P/9sAQwECAgIEBAQHBAQHEAsJCxAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ/90ABAAB/9oADAMBAAIRAxEAPwD4vooor+Uz/fw//9k=";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("picture conversion", () => {
  it("removes its files when it is interrupted", async () => {
    const root = mkdtempSync(join(tmpdir(), "apple-notes-test-")),
      temporary = join(root, "tmp"),
      started = join(root, "started");
    try {
      mkdirSync(temporary);
      writeFileSync(join(root, "osascript"), `#!/bin/sh\n: > '${started}'\nexec sleep 30\n`, { mode: 0o755 });
      vi.stubEnv("TMPDIR", temporary);
      vi.stubEnv("PATH", root + ":" + process.env["PATH"]);
      const interrupt = new AbortController(),
        converted = Effect.runPromise(dataUrlToWebp("data:image/png;base64,AAAA"), { signal: interrupt.signal }),
        outcome = expect(converted).rejects.toThrow();
      await vi.waitFor(() => expect(existsSync(started)).toBe(true), 10_000);
      expect(readdirSync(temporary)).toHaveLength(1);
      interrupt.abort();
      await outcome;
      expect(readdirSync(temporary)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("fails for an address that holds no picture", async () => {
    await expect(Effect.runPromise(dataUrlToWebp("cid:1"))).rejects.toThrow("A picture could not be converted.");
  });

  it.skipIf(!canConvert)("turns a sideways photo upright", async () => {
    const webp = Buffer.from(await (await Effect.runPromise(dataUrlToWebp("data:image/jpeg;base64," + SIDEWAYS_JPEG))).arrayBuffer());
    expect(webp.toString("latin1", 8, 16)).toBe("WEBPVP8 ");
    expect([webp.readUInt16LE(26) & 0x3fff, webp.readUInt16LE(28) & 0x3fff]).toEqual([2, 4]);
  });

  it.skipIf(!canConvert)("fails for a damaged picture", async () => {
    await expect(Effect.runPromise(dataUrlToWebp("data:image/png;base64,AAAA"))).rejects.toThrow("A picture could not be converted.");
  });
});
