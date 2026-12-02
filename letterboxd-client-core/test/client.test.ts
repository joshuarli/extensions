import type { Page } from "playwright";
import { describe, expect, it } from "vitest";
import { fetchLetterboxdTexts } from "../src/client.ts";

describe("fetchLetterboxdTexts", () => {
  it("closes the fetch page and rejects when interrupted during a stalled evaluation", async () => {
    let closed = false;
    const page = {
      evaluate: () => new Promise<never>(() => {}),
      close: async () => { closed = true; },
    } as unknown as Page;
    const controller = new AbortController();
    const pending = fetchLetterboxdTexts(page, ["https://letterboxd.com/film/example/"], controller.signal, undefined);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(closed).toBe(true);
  });
});
