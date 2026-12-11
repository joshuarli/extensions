import { createHash } from "node:crypto";
import { join } from "node:path";
import { Schema } from "effect";
import { maxCodePoints, STRICT_FIELDS, type ResearchError } from "./contract.ts";
import { isEvidenceDate } from "./evidence/render.ts";
import { checkedDirectory, ensureDirectory, publish, readBounded, sourceDirectory } from "./store/source-revisions.ts";

export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export const Digest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
export const RecordId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/u));
export const DateOnly = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u), Schema.makeFilter(isEvidenceDate, {
  toJsonSchema: () => ({ format: "date" }),
}));
export const line = (limit: number) => Schema.String.check(maxCodePoints(limit), Schema.isPattern(/^(?!.*\p{Cc}).*\S.*$/u));

export class OfflineError extends Error {
  readonly failure: ResearchError;

  constructor(failure: ResearchError) {
    super(failure.message);
    this.failure = failure;
  }
}

export function invalidInput(message: string): never {
  throw new OfflineError({ kind: "usage", code: "invalid-input", message });
}

type Collection = "host-imports" | "captures" | "claims" | "content-copies";
const decodeId = Schema.decodeUnknownSync(RecordId);
const utf8 = new TextDecoder("utf-8", { fatal: true });
export const maxReceiptBytes = 2 * 1024 * 1024;

export async function writeRecord(root: string, collection: Collection, id: string, value: object): Promise<void> {
  const key = decodeId(id);
  const bytes = Buffer.from(JSON.stringify(value) + "\n");
  if (bytes.byteLength > maxReceiptBytes) invalidInput("The packet record exceeds its byte limit.");
  const directory = join(await sourceDirectory(root), collection);
  await ensureDirectory(directory);
  await publish(join(directory, key + ".json"), bytes, maxReceiptBytes);
}

export async function readRecord<S extends Schema.ConstraintDecoder<unknown>>(
  root: string, collection: Collection, id: string, schema: S,
): Promise<S["Type"] | null> {
  const key = decodeId(id);
  const directory = join(await sourceDirectory(root), collection);
  try {
    await checkedDirectory(directory);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
  const bytes = await readBounded(join(directory, key + ".json"), maxReceiptBytes);
  if (bytes === null) return null;
  const input: unknown = JSON.parse(utf8.decode(bytes));
  return Schema.decodeUnknownSync(schema, STRICT_FIELDS)(input);
}
