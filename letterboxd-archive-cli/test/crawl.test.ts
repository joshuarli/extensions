import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTempDir } from "../../lib/test/tmp.ts";
import type { LetterboxdClientOptions, ScanResumePosition } from "../../letterboxd-client-core/src/client.ts";
import { run } from "../src/main.ts";
import type { Options } from "../src/options.ts";
import { archiveDatabasePath, openArchiveStore } from "../src/sqlite-store.ts";

const LAST_PAGE = 7;

function options(outRoot: string, all: boolean): Options {
  return {
    year: 2025, month: 12, all, slugsFile: undefined, outRoot,
    pauseMs: 0, concurrency: 1, rate: 0, cdpUrl: "http://127.0.0.1:1",
  };
}

function indexScanner(stopAfterPage: number) {
  const starts: { year: number; page: number }[] = [];
  const connect = async (client: LetterboxdClientOptions) => {
    async function* scan(year: number, resume?: ScanResumePosition): AsyncGenerator<never> {
      starts.push({ year, page: resume?.pageNumber ?? 1 });
      for (let page = resume?.pageNumber ?? 1; page <= LAST_PAGE; page++) {
        if (page > stopAfterPage) throw new Error("browser lost");
        await client.onScanPageComplete?.(year, page, "https://letterboxd.com/film/last-on-" + page + "/");
      }
    }
    return {
      filmsForMonth: (year: number) => scan(year),
      filmsForYear: scan,
      filmsBySlug: () => scan(0),
      close: async () => {},
    };
  };
  return { starts, connect };
}

describe("crawl resume", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2025-12-31T12:00:00Z") });
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("starts a year at page 1 after a month scan of the same year", async () => {
    const root = makeTempDir("letterboxd-month-then-all-");
    const signal = new AbortController().signal;
    await run(options(root, false), signal, indexScanner(LAST_PAGE).connect);
    const crawl = indexScanner(LAST_PAGE);
    await run(options(root, true), signal, crawl.connect);
    expect(crawl.starts[0]).toEqual({ year: 2025, page: 1 });
    const store = openArchiveStore(archiveDatabasePath(root));
    expect(store.completedYears().has(2025)).toBe(true);
    store.close();
  });

  it("resumes an interrupted year crawl even after a month scan", async () => {
    const root = makeTempDir("letterboxd-all-resume-");
    const signal = new AbortController().signal;
    await expect(run(options(root, true), signal, indexScanner(3).connect)).rejects.toThrow("browser lost");
    await run(options(root, false), signal, indexScanner(LAST_PAGE).connect);
    const crawl = indexScanner(LAST_PAGE);
    await run(options(root, true), signal, crawl.connect);
    expect(crawl.starts[0]).toEqual({ year: 2025, page: 3 });
  });
});
