export async function readBody(response: Response, maxBytes: number): Promise<Blob> {
  const chunks: Uint8Array<ArrayBuffer>[] = [],
    reader = response.body?.getReader();
  if (!reader) throw new Error("The answer is empty.");
  for (let size = 0; ; ) {
    const { done, value } = await reader.read();
    if (done) return new Blob(chunks);
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error("The answer is too large.");
    }
    chunks.push(value);
  }
}
