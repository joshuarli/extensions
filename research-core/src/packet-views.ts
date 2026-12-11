import { createHash, randomUUID } from "node:crypto";
import { lstat, open, rename, unlink, type FileHandle } from "node:fs/promises";
import { dirname, join } from "node:path";
import { MAX_VIEW_BYTES, VERIFIED_VIEW_HEADER } from "./evidence/render.ts";
import { INITIAL_PACKET_VIEWS, PACKET_LAYOUT, PacketError } from "./packet.ts";
import { checkedDirectory, readBounded, sourceDirectory } from "./store/source-revisions.ts";

export const PACKET_VIEW_GUARD = ".packet-views.lock";
const guardBusy = `Packet view refresh is busy. If a writer exited without releasing the guard, remove ${PACKET_VIEW_GUARD} only after confirming no writer is active.`;
const header = Buffer.from(VERIFIED_VIEW_HEADER);
const markerPrefix = "<!-- packet-view-sha256: ";
const markerSuffix = " -->\n";
const markerLength = markerPrefix.length + 64 + markerSuffix.length;
const maxStoredViewBytes = MAX_VIEW_BYTES + markerLength;

type ViewName = keyof typeof INITIAL_PACKET_VIEWS;

function integrityMarker(name: ViewName, body: Buffer): Buffer {
  const digest = createHash("sha256").update(name).update("\0").update(body).digest("hex");
  return Buffer.from(markerPrefix + digest + markerSuffix);
}

function isGeneratedView(name: ViewName, bytes: Buffer): boolean {
  const markerAt = bytes.length - markerLength;
  return markerAt >= header.length && bytes.subarray(0, header.length).equals(header) &&
    bytes.subarray(markerAt).equals(integrityMarker(name, bytes.subarray(0, markerAt)));
}

async function checkDestination(path: string, name: ViewName): Promise<Buffer | null> {
  try {
    const stat = await lstat(path).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
      throw error;
    });
    if (stat === null) return null;
    if (stat.isFile() && stat.nlink === 1) {
      const bytes = await readBounded(path, maxStoredViewBytes);
      if (bytes === null || bytes.equals(Buffer.from(INITIAL_PACKET_VIEWS[name])) || isGeneratedView(name, bytes)) {
        return bytes;
      }
    }
  } catch {
    // Reject unreadable or non-regular destinations before touching either view.
  }
  throw new PacketError("view-protected", `${name} is edited, unrecognized, or unreadable. Move it to a backup path and rerun export --write-views.`);
}

function sameContent(before: Buffer | null, after: Buffer | null): boolean {
  return before === null || after === null ? before === after : before.equals(after);
}

type RenderedViews = { report: string; timeline: string };

async function confirmGuard(path: string, guard: FileHandle): Promise<void> {
  const held = await guard.stat();
  const current = await lstat(path).catch(() => null);
  if (current?.dev !== held.dev || current.ino !== held.ino) throw new PacketError("views-busy", guardBusy);
}

/** Serialize canonical reads and both view replacements for writers using this packet. */
export async function writePacketViews(
  directory: string, render: (root: string) => Promise<RenderedViews>,
): Promise<RenderedViews> {
  const root = dirname(await sourceDirectory(directory));
  const path = join(root, PACKET_VIEW_GUARD);
  const guard = await open(path, "wx", 0o600).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") {
      throw new PacketError("views-busy", guardBusy);
    }
    throw error;
  });
  let published = false;
  try {
    const rendered = await render(root);
    await confirmGuard(path, guard);
    const written = await publishPacketViews(root, rendered);
    published = true;
    return written;
  } finally {
    try {
      try {
        await confirmGuard(path, guard);
        await unlink(path);
      } finally {
        await guard.close();
      }
    } catch {
      // Preserve a verification or partial-publication error. A leftover guard remains busy.
      if (published) throw new PacketError("view-write-failed",
        `Both views were replaced, but guard release could not be confirmed. Remove a leftover ${PACKET_VIEW_GUARD} only after confirming no writer is active.`);
    }
  }
}

async function publishPacketViews(root: string, rendered: RenderedViews): Promise<RenderedViews> {
  function prepare(key: keyof RenderedViews) {
    const name = PACKET_LAYOUT[key];
    const body = Buffer.from(rendered[key]);
    if (body.length > MAX_VIEW_BYTES || !body.subarray(0, header.length).equals(header)) {
      throw new PacketError("invalid-result", "A rendered packet view does not meet its format or size limit.");
    }
    return { name, destination: join(root, name), bytes: Buffer.concat([body, integrityMarker(name, body)]) };
  }
  const report = prepare("report");
  const timeline = prepare("timeline");
  const views = [report, timeline];
  const staged: { path: string; view: (typeof views)[number]; previous: Buffer | null }[] = [];
  let updates = 0;
  try {
    // Validate both destinations before staging even one view.
    const previous = await Promise.all(views.map(({ destination, name }) => checkDestination(destination, name)));
    for (const [index, view] of views.entries()) {
      const path = join(root, `.staged-view-${randomUUID()}`);
      const file = await open(path, "wx", 0o600);
      staged.push({ path, view, previous: previous[index] ?? null });
      try {
        await file.writeFile(view.bytes);
        await file.sync();
      } finally {
        await file.close();
      }
    }

    for (const { path, view, previous: before } of staged) {
      const current = await checkDestination(view.destination, view.name);
      if (!sameContent(before, current)) {
        throw new PacketError("view-protected", "A packet view changed during export. Refresh again after the other writer finishes.");
      }
      await rename(path, view.destination);
      updates += 1;
    }
    await checkedDirectory(root, true);
    return { report: report.bytes.toString("utf8"), timeline: timeline.bytes.toString("utf8") };
  } catch (error) {
    if (updates === 1) {
      throw new PacketError("views-partial", "report.md was replaced, but timeline.md was not. Run export --write-views again after resolving the destination issue.");
    }
    if (updates === 2) {
      throw new PacketError("view-write-failed", "Both views were replaced, but directory sync failed. Run export --write-views again to confirm durability.");
    }
    if (error instanceof PacketError) throw error;
    throw new PacketError("view-write-failed", "No packet view was replaced. Check the packet directory and available space.");
  } finally {
    await Promise.allSettled(staged.map(({ path }) => unlink(path)));
  }
}
