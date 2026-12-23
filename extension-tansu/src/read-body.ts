import { SourceError } from "./imports.ts";

export async function readBody(response: Response, maxBytes: number): Promise<Blob> {
  const chunks: Uint8Array<ArrayBuffer>[] = [],
    reader = response.body?.getReader();
  if (!reader) throw new SourceError({ message: "The answer is empty.", retryable: false });
  for (let size = 0; ; ) {
    const { done, value } = await reader.read();
    if (done) return new Blob(chunks);
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new SourceError({ message: "The answer is too large.", retryable: false });
    }
    chunks.push(value);
  }
}
