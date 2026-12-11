import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Schema } from "effect";
import { ResearchQuestionSchema, STRICT_FIELDS, type ResearchExecutionError } from "./contract.ts";

export const PACKET_LAYOUT = {
  manifest: "manifest.json",
  claims: "claims.jsonl",
  sources: "sources",
  readme: "README.md",
  report: "report.md",
  timeline: "timeline.md",
} as const;

export const INITIAL_PACKET_VIEWS = {
  [PACKET_LAYOUT.report]: "# Report\n\nResearch has not started.\n",
  [PACKET_LAYOUT.timeline]: "# Timeline\n\nNo events have been recorded.\n",
} as const;

export const PACKET_VERSION = 1;
export const MAX_MANIFEST_BYTES = 16_384;

export const PacketManifestSchema = Schema.Struct({
  version: Schema.Literal(PACKET_VERSION),
  packetId: Schema.String.check(Schema.isUUID(4)),
  question: ResearchQuestionSchema,
  createdAt: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u)),
});

export type PacketManifest = typeof PacketManifestSchema.Type;

const decodeManifest = Schema.decodeUnknownSync(PacketManifestSchema, STRICT_FIELDS);
const CREATE_FILE = { encoding: "utf8", flag: "wx", flush: true, mode: 0o600 } as const;

export class PacketError extends Error {
  readonly failure: ResearchExecutionError;

  constructor(code: ResearchExecutionError["code"], message: string) {
    super(message);
    this.failure = { kind: "execution", code, message };
  }
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

async function syncDirectory(directory: string): Promise<void> {
  const file = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}

export async function createPacket(directory: string, question: string): Promise<PacketManifest> {
  const root = resolve(directory);
  try {
    await mkdir(root, { mode: 0o700 });
  } catch (error) {
    if (hasCode(error, "EEXIST")) {
      throw new PacketError("packet-exists", "Choose a new directory, or use status to reopen the existing packet.");
    }
    throw error;
  }
  const manifest: PacketManifest = {
    version: PACKET_VERSION, packetId: randomUUID(), question, createdAt: new Date().toISOString(),
  };
  const files = [
    [PACKET_LAYOUT.readme, "# Research packet\n\nSee manifest.json for the question and packet ID.\n"],
    ...Object.entries(INITIAL_PACKET_VIEWS),
    [PACKET_LAYOUT.claims, ""],
  ] as const;
  await mkdir(join(root, PACKET_LAYOUT.sources), { mode: 0o700 });
  for (const [name, text] of files) await writeFile(join(root, name), text, CREATE_FILE);
  const staged = join(root, `.${PACKET_LAYOUT.manifest}.tmp`);
  await writeFile(staged, JSON.stringify(manifest, null, 2) + "\n", CREATE_FILE);
  // Publish the manifest after the skeleton is in place. Leave interrupted directories for inspection.
  await link(staged, join(root, PACKET_LAYOUT.manifest));
  await unlink(staged);
  await syncDirectory(root);
  await syncDirectory(dirname(root));
  return manifest;
}

async function readManifest(path: string): Promise<PacketManifest> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) {
      throw new PacketError("packet-invalid", "The packet manifest must be a regular file.");
    }
    const bytes = Buffer.alloc(MAX_MANIFEST_BYTES + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > MAX_MANIFEST_BYTES) {
      throw new PacketError("packet-invalid", "The packet manifest exceeds its size limit.");
    }
    try {
      const json: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)));
      return decodeManifest(json);
    } catch {
      throw new PacketError("packet-invalid", "The packet manifest does not match the supported format.");
    }
  } finally {
    await file.close();
  }
}

export async function openPacket(directory: string): Promise<PacketManifest> {
  const root = resolve(directory);
  try {
    if (!(await lstat(root)).isDirectory()) {
      throw new PacketError("packet-invalid", "Select a packet directory rather than a file or symbolic link.");
    }
  } catch (error) {
    if (hasCode(error, "ENOENT")) throw new PacketError("packet-not-found", "Select an existing packet directory.");
    throw error;
  }
  try {
    const manifest = await readManifest(join(root, PACKET_LAYOUT.manifest));
    if (!(await lstat(join(root, PACKET_LAYOUT.claims))).isFile()
      || !(await lstat(join(root, PACKET_LAYOUT.sources))).isDirectory()) {
      throw new PacketError("packet-invalid", "The packet must contain a claims file and a sources directory.");
    }
    return manifest;
  } catch (error) {
    if (hasCode(error, "ENOENT")) {
      throw new PacketError("packet-incomplete", "The packet is missing a manifest, claims file, or sources directory.");
    }
    if (hasCode(error, "ELOOP")) throw new PacketError("packet-invalid", "The packet manifest must not be a symbolic link.");
    throw error;
  }
}
