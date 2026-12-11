import { join } from "node:path";
import { Schema } from "effect";
import { STRICT_FIELDS } from "../contract.ts";
import { isEvidenceDate } from "../evidence/render.ts";
import {
  checkedDirectory, derivativePassage, ensureDirectory, maxDerivativeBytes, publish,
  readBounded, readSourceDerivative, sourceDirectory, type LoadedDerivative,
} from "./source-revisions.ts";

const collection = "publication-dates";
const maxRecordBytes = 1024;
const utf8 = new TextDecoder("utf-8", { fatal: true });
const digestSchema = Schema.String.check(Schema.isBetweenLength(64, 64), Schema.isPattern(/^[a-f0-9]{64}$/u));
const decodeDigest = Schema.decodeUnknownSync(digestSchema);
const day = Schema.String.check(Schema.isBetweenLength(10, 10), Schema.makeFilter(isEvidenceDate, {
  toJsonSchema: () => ({ format: "date" }),
}));
const offset = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: maxDerivativeBytes }));
export const publicationDateInputSchema = Schema.Struct({
  revisionId: digestSchema,
  publicationDate: day,
  evidence: Schema.Struct({ derivativeId: digestSchema, startByte: offset, endByte: offset }),
});
const publicationDateRecord = Schema.Struct({ version: Schema.Literal(1), ...publicationDateInputSchema.fields });
const decodeInput = Schema.decodeUnknownSync(publicationDateInputSchema, STRICT_FIELDS);
const decodeRecord = Schema.decodeUnknownSync(publicationDateRecord, STRICT_FIELDS);

export const publicationDateFilterSchema = Schema.Struct({
  from: Schema.optionalKey(day),
  through: Schema.optionalKey(day),
}).check(Schema.makeFilter(({ from, through }) =>
  (from !== undefined || through !== undefined) && (from === undefined || through === undefined || from <= through),
));
export type PublicationDateFilter = typeof publicationDateFilterSchema.Type;
export type PublicationDateInput = typeof publicationDateInputSchema.Type;
export type SourcePublicationDate = typeof publicationDateRecord.Type;

function recordFor(input: PublicationDateInput): SourcePublicationDate {
  const { revisionId, publicationDate, evidence: { derivativeId, startByte, endByte } } = input;
  return { version: 1, revisionId, publicationDate, evidence: { derivativeId, startByte, endByte } };
}

const encode = (record: SourcePublicationDate) => Buffer.from(JSON.stringify(record) + "\n");

/** Load the canonical assertion. Callers that already open the corpus verify its quote against their loaded derivative. */
export async function readPublicationDateRecord(directory: string, revisionId: string): Promise<SourcePublicationDate | null> {
  const id = decodeDigest(revisionId);
  const path = join(directory, collection);
  try {
    await checkedDirectory(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
  const bytes = await readBounded(join(path, id + ".json"), maxRecordBytes);
  if (bytes === null) return null;
  const value: unknown = JSON.parse(utf8.decode(bytes));
  const record = recordFor(decodeRecord(value));
  if (record.revisionId !== id || !bytes.equals(encode(record))) throw new Error("Invalid canonical publication date record");
  return record;
}

export function verifyPublicationDate(record: SourcePublicationDate, loaded: LoadedDerivative): void {
  const { evidence } = record;
  if (loaded.source.revisionId !== record.revisionId || loaded.derivative.derivativeId !== evidence.derivativeId) {
    throw new Error("Publication date evidence must belong to the same raw revision");
  }

  // The offline Markdown projection escapes ASCII punctuation as decimal character references.
  const { passage } = derivativePassage(loaded, evidence.startByte, evidence.endByte);
  const quote = passage.replaceAll("&#45;", "-").replaceAll("&#58;", ":").replaceAll("&#34;", '"').trim();
  const marker = /^(?:"?datePublished"?\s*:\s*"?|(?:published(?: on)?|publication date)(?:\s*:\s*|\s+))(\d{4}-\d{2}-\d{2})(?!\d)/iu;
  const dated = quote.match(/(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/gu);
  if (marker.exec(quote)?.[1] !== record.publicationDate || dated?.length !== 1) {
    throw new Error("Publication date evidence must explicitly label the asserted ISO day");
  }
}

async function verifyStoredProof(root: string, record: SourcePublicationDate): Promise<void> {
  const loaded = await readSourceDerivative(root, record.evidence.derivativeId);
  if (loaded === null) throw new Error("Missing publication date evidence");
  verifyPublicationDate(record, loaded);
}

/** Record the host's explicitly qualified publication assertion, preserving the source and all locators. */
export async function recordSourcePublicationDate(root: string, assertion: PublicationDateInput): Promise<SourcePublicationDate> {
  const record = recordFor(decodeInput(assertion));
  const directory = join(await sourceDirectory(root), collection);
  await verifyStoredProof(root, record);
  await ensureDirectory(directory);
  await publish(join(directory, record.revisionId + ".json"), encode(record), maxRecordBytes);
  return record;
}

export async function readSourcePublicationDate(root: string, revisionId: string): Promise<SourcePublicationDate | null> {
  const record = await readPublicationDateRecord(await sourceDirectory(root), revisionId);
  if (record !== null) await verifyStoredProof(root, record);
  return record;
}
