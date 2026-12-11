import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { VERIFIED_VIEW_HEADER } from "../src/evidence/render.ts";
import { INITIAL_PACKET_VIEWS, PACKET_LAYOUT, createPacket } from "../src/packet.ts";
import { PACKET_VIEW_GUARD, writePacketViews } from "../src/packet-views.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, rename: vi.fn(fs.rename) };
});

it("reports a partial update after the first rename and can regenerate both views", async () => {
  const root = await mkdtemp(join(tmpdir(), "packet-views-interrupted-"));
  const packet = join(root, "packet");
  const real = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  const views = {
    report: VERIFIED_VIEW_HEADER + "Report fixture.\n",
    timeline: VERIFIED_VIEW_HEADER + "Timeline fixture.\n",
  };
  const published = (key: keyof typeof views) => {
    const digest = createHash("sha256").update(PACKET_LAYOUT[key]).update("\0").update(views[key]).digest("hex");
    return views[key] + `<!-- packet-view-sha256: ${digest} -->\n`;
  };
  try {
    await createPacket(packet, "When did this happen?");
    vi.mocked(rename).mockImplementation(async (source, destination) => {
      if (destination === join(packet, PACKET_LAYOUT.timeline)) throw new Error("Injected second rename failure");
      await real.rename(source, destination);
    });
    await expect(writePacketViews(packet, async () => views)).rejects.toMatchObject({ failure: { code: "views-partial" } });
    await expect(readFile(join(packet, PACKET_LAYOUT.report), "utf8")).resolves.toBe(published("report"));
    await expect(readFile(join(packet, PACKET_LAYOUT.timeline), "utf8")).resolves.toBe(INITIAL_PACKET_VIEWS[PACKET_LAYOUT.timeline]);
    const entries = await readdir(packet);
    expect(entries).not.toContain(PACKET_VIEW_GUARD);
    expect(entries.filter((name) => name.startsWith(".staged-view-"))).toEqual([]);

    vi.mocked(rename).mockImplementation(real.rename);
    await expect(writePacketViews(packet, async () => views))
      .resolves.toEqual({ report: published("report"), timeline: published("timeline") });
    await expect(readFile(join(packet, PACKET_LAYOUT.report), "utf8")).resolves.toBe(published("report"));
    await expect(readFile(join(packet, PACKET_LAYOUT.timeline), "utf8")).resolves.toBe(published("timeline"));
    expect(await readdir(packet)).not.toContain(PACKET_VIEW_GUARD);
  } finally {
    vi.mocked(rename).mockImplementation(real.rename);
    await rm(root, { recursive: true, force: true });
  }
});
