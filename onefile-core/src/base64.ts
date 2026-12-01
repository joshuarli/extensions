const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

const reverseAlphabet = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let index = 0; index < alphabet.length; index += 1) {
    table[alphabet.charCodeAt(index)] = index;
  }
  return table;
})();

const triplesPerChunk = 8192;

export function encodeBase64(bytes: Uint8Array): string {
  const parts: string[] = [],
    tripleCount = Math.floor(bytes.length / 3);
  for (let start = 0; start < tripleCount; start += triplesPerChunk) {
    const end = Math.min(start + triplesPerChunk, tripleCount);
    let text = "";
    for (let triple = start; triple < end; triple += 1) {
      const offset = triple * 3,
        value = ((bytes[offset] ?? 0) << 16) | ((bytes[offset + 1] ?? 0) << 8) | (bytes[offset + 2] ?? 0);
      text +=
        alphabet.charAt((value >> 18) & 63) +
        alphabet.charAt((value >> 12) & 63) +
        alphabet.charAt((value >> 6) & 63) +
        alphabet.charAt(value & 63);
    }
    parts.push(text);
  }
  const remainder = bytes.length - tripleCount * 3;
  if (remainder === 1) {
    const value = (bytes[tripleCount * 3] ?? 0) << 16;
    parts.push(`${alphabet.charAt((value >> 18) & 63)}${alphabet.charAt((value >> 12) & 63)}==`);
  } else if (remainder === 2) {
    const value = ((bytes[tripleCount * 3] ?? 0) << 16) | ((bytes[tripleCount * 3 + 1] ?? 0) << 8);
    parts.push(
      `${alphabet.charAt((value >> 18) & 63)}${alphabet.charAt((value >> 12) & 63)}${alphabet.charAt((value >> 6) & 63)}=`,
    );
  }
  return parts.join("");
}

export function decodeBase64(text: string): Uint8Array {
  const values: number[] = [];
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 61) break;
    if (code > 127) continue;
    const value = reverseAlphabet[code] ?? -1;
    if (value >= 0) values.push(value);
  }
  const bytes = new Uint8Array(Math.floor((values.length * 6) / 8));
  let buffer = 0,
    bits = 0,
    offset = 0;
  for (const value of values) {
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[offset] = (buffer >> bits) & 0xff;
      offset += 1;
    }
  }
  return bytes;
}
