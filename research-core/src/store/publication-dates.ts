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
export const publicationDateRecord = Schema.Struct({
  version: Schema.Literal(2),
  kind: Schema.Literal("source-asserted"),
  semanticReview: Schema.Literal("unreviewed"),
  ...publicationDateInputSchema.fields,
});
const decodeInput = Schema.decodeUnknownSync(publicationDateInputSchema, STRICT_FIELDS);
const decodeRecord = Schema.decodeUnknownSync(publicationDateRecord, STRICT_FIELDS);

export const publicationDateFilterSchema = Schema.Struct({
  from: Schema.optionalKey(day),
  through: Schema.optionalKey(day),
}).check(Schema.makeFilter(({ from, through }) =>
  (from !== undefined || through !== undefined) && (from === undefined || through === undefined || from <= through),
  { toJsonSchema: () => ({ anyOf: [{ required: ["from"] }, { required: ["through"] }] }) },
));
export type PublicationDateFilter = typeof publicationDateFilterSchema.Type;
export type PublicationDateInput = typeof publicationDateInputSchema.Type;
export type SourcePublicationDate = typeof publicationDateRecord.Type;

function recordFor(input: PublicationDateInput): SourcePublicationDate {
  const { revisionId, publicationDate, evidence: { derivativeId, startByte, endByte } } = input;
  return {
    version: 2, kind: "source-asserted", semanticReview: "unreviewed",
    revisionId, publicationDate, evidence: { derivativeId, startByte, endByte },
  };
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

function publicationObservation(passage: string): string | null {
  // The offline Markdown projection escapes these ASCII punctuation characters.
  const line = passage.replaceAll("&#45;", "-").replaceAll("&#58;", ":").replaceAll("&#34;", '"')
    .replace(/^[ \t]+|[ \t]+$/gu, "");
  const label = /^(?:published(?: on)?|publication date)(?:[ \t]*:[ \t]*|[ \t]+(?=\d))/iu.exec(line);
  if (label) return line.slice(label[0].length);
  const field = /^"datePublished"[ \t]*:[ \t]*/u.exec(line);
  if (!field) return null;
  // An empty value still marks an observation, but cannot establish a day.
  const value = line.slice(field[0].length);
  const exact = /^"(\d{4}-\d{2}-\d{2})"[ \t]*,?$/u.exec(value);
  return exact?.[0] === value ? exact[1] ?? "" : "";
}

function onlyPublicationObservation(bytes: Uint8Array): void {
  const text = utf8.decode(bytes);
  let observations = 0;
  for (let start = 0; start < text.length;) {
    const newline = text.indexOf("\n", start);
    const end = newline < 0 ? text.length : newline;
    const lineEnd = newline >= 0 && text[end - 1] === "\r" ? end - 1 : end;
    if (publicationObservation(text.slice(start, lineEnd)) !== null && ++observations > 1) {
      throw new Error("Multiple publication date observations require source qualification");
    }
    start = end + 1;
  }
}

export function verifyPublicationDate(record: SourcePublicationDate, loaded: LoadedDerivative): void {
  const { evidence } = record;
  if (loaded.source.revisionId !== record.revisionId || loaded.derivative.derivativeId !== evidence.derivativeId) {
    throw new Error("Publication date evidence must belong to the same raw revision");
  }

  const { startByte, endByte } = evidence;
  const { passage } = derivativePassage(loaded, startByte, endByte);
  const { bytes } = loaded;
  const newline = bytes.indexOf(0x0a, startByte);
  const lineEnd = newline < 0 ? bytes.length : bytes[newline - 1] === 0x0d ? newline - 1 : newline;
  if ((startByte > 0 && bytes[startByte - 1] !== 0x0a) || endByte !== lineEnd) {
    throw new Error("Publication date evidence must cover one complete source line");
  }
  if (publicationObservation(passage) !== record.publicationDate) {
    throw new Error("Publication date evidence must explicitly label only the asserted ISO day");
  }
  onlyPublicationObservation(bytes);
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
