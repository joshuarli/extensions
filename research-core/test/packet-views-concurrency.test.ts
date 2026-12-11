import { mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import { VERIFIED_VIEW_HEADER } from "../src/evidence/render.ts";
import { createPacket } from "../src/packet.ts";
import { publishPacketViews } from "../src/packet-views.ts";

vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return { ...fs, rename: vi.fn(fs.rename) };
});

it("reports actual overlapping export results", { timeout: 10000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "views-overlap-"));
  const packet = join(root, "packet");
  const real = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  const waiting = new Map<string, { source: Parameters<typeof rename>[0]; dest: Parameters<typeof rename>[1]; resolve: () => void; reject: (e: unknown) => void }[]>();
  const record = (name: string) => VERIFIED_VIEW_HEADER + name + "\n";
  try {
    await createPacket(packet, "Concurrency fixture");
    vi.mocked(rename).mockImplementation((source, dest) => new Promise<void>((resolve, reject) => {
      const key = String(dest).endsWith("report.md") ? "report" : "timeline";
      const group = waiting.get(key) ?? [];
      group.push({ source, dest, resolve, reject });
      waiting.set(key, group);
      if (group.length === 2) {
        void (async () => {
          const byContent = await Promise.all(group.map(async item => ({ item, content: await real.readFile(item.source, "utf8") })));
          const first = byContent.find(item => item.content.includes(key === "report" ? "A-report" : "B-timeline"))!;
          const second = byContent.find(item => item !== first)!;
          for (const item of [first.item, second.item]) await real.rename(item.source, item.dest);
          for (const { item } of byContent) item.resolve();
        })().catch(error => group.forEach(item => item.reject(error)));
      }
    }));
    const results = await Promise.allSettled([
      publishPacketViews(packet, { report: record("A-report"), timeline: record("A-timeline") }),
      publishPacketViews(packet, { report: record("B-report"), timeline: record("B-timeline") }),
    ]);
    const report = await readFile(join(packet, "report.md"), "utf8");
    const timeline = await readFile(join(packet, "timeline.md"), "utf8");
    expect(results.map(r => r.status)).toEqual(["fulfilled", "fulfilled"]);
    expect(report).toBe(record("B-report"));
    expect(timeline).toBe(record("A-timeline"));
  } finally {
    vi.mocked(rename).mockImplementation(real.rename);
    await rm(root, { recursive: true, force: true });
  }
});
