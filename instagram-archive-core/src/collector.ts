import { AcquisitionFailure, ProfilePagination } from "./parser.ts";

export function parseSample(input: string): string[] {
  const rows = input.split(/\r?\n/).filter((line) => line.length > 0).map((line) => line.split("\t"));
  const header = rows.shift();
  const index = header?.findIndex((name) => name === "shortid" || name === "shortcode") ?? -1;
  if (index < 0) throw new AcquisitionFailure("sample must include a shortid column");
  const result = rows.map((row) => row[index] ?? "");
  if (!result.length || result.some((id) => !/^[A-Za-z0-9_-]+$/.test(id)) || new Set(result).size !== result.length) throw new AcquisitionFailure("sample contains invalid or duplicate shortids");
  return result;
}

export async function collectProfile(browser: { profileQuery(username: string, cursor: string | null): Promise<unknown> }, username: string): Promise<{ ids: string[]; pages: number }> {
  const pagination = new ProfilePagination();
  const ids = new Set<string>();
  let cursor: string | null = null;
  let pages = 0;
  while (true) {
    const page = pagination.accept(await browser.profileQuery(username, cursor));
    pages++;
    for (const post of page.posts) ids.add(post.shortid);
    if (!page.hasNext) return { ids: [...ids], pages };
    cursor = page.cursor;
  }
}

export async function collectSaved(browser: { savedGrid(): Promise<{ ids: string[]; height: number }>; scroll(height: number): Promise<void> }): Promise<{ ids: string[]; scrolls: number }> {
  const ids = new Set<string>();
  let previousHeight = 0;
  let stalls = 0;
  let scrolls = 0;
  while (stalls < 5) {
    const grid = await browser.savedGrid();
    if (!Number.isFinite(grid.height) || grid.height <= 0 || grid.ids.some((id) => !/^[A-Za-z0-9_-]+$/.test(id))) throw new AcquisitionFailure("unrecognized saved grid");
    const before = ids.size;
    for (const id of grid.ids) ids.add(id);
    stalls = ids.size === before && grid.height <= previousHeight + 10 ? stalls + 1 : 0;
    previousHeight = grid.height;
    scrolls++;
    if (stalls < 5) await browser.scroll(grid.height);
  }
  if (!ids.size) throw new AcquisitionFailure("saved grid has no recognized posts");
  return { ids: [...ids], scrolls };
}
