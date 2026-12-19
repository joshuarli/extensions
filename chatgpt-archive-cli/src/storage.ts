import {
  appendFileSync,
  closeSync,
  createReadStream,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname } from "node:path";

export interface ArchiveFs {
  mkdir(path: string): void;
  readText(path: string): string | null;
  appendText(path: string, text: string): void;
  writeText(path: string, text: string): void;
  writeAtomicText(path: string, text: string): void;
  /** Stream the file line by line without loading it whole. */
  readLines(path: string): AsyncIterable<string>;
  /** Atomically replace a file with the lines produced by `write`. */
  rewriteLines(path: string, write: (emit: (line: string) => void) => AsyncIterable<void> | void): Promise<void>;
  listDirs(path: string): readonly string[];
  exists(path: string): boolean;
  writeBytes(path: string, bytes: Uint8Array): void;
  rename(from: string, to: string): void;
  remove(path: string): void;
}

export function createNodeArchiveFs(): ArchiveFs {
  return {
    mkdir(path) {
      mkdirSync(path, { recursive: true });
    },
    readText(path) {
      try {
        return readFileSync(path, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    },
    async *readLines(path) {
      const stream = createReadStream(path, { encoding: "utf8", highWaterMark: 1024 * 1024 });
      let buffer = "";
      for await (const chunk of stream) {
        buffer += chunk as string;
        let index: number;
        while ((index = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, index);
          buffer = buffer.slice(index + 1);
          if (line.length > 0) yield line;
        }
      }
      if (buffer.length > 0) yield buffer;
    },
    async rewriteLines(path, write) {
      mkdirSync(dirname(path), { recursive: true });
      const part = path + ".compact." + process.pid + ".part";
      const descriptor = openSync(part, "w", 0o600);
      try {
        const emit = (line: string): void => { writeSync(descriptor, line + "\n"); };
        const result = write(emit);
        if (result !== undefined) await result;
        fsyncSync(descriptor);
      } catch (error) {
        try { rmSync(part, { force: true }); } catch { /* best effort */ }
        throw error;
      } finally {
        closeSync(descriptor);
      }
      renameSync(part, path);
    },
    appendText(path, text) {
      appendFileSync(path, text, { mode: 0o600 });
    },
    writeText(path, text) {
      writeFileSync(path, text, { mode: 0o600 });
    },
    writeAtomicText(path, text) {
      mkdirSync(dirname(path), { recursive: true });
      const part = path + ".part";
      try {
        writeFileSync(part, text, { mode: 0o600 });
        renameSync(part, path);
      } catch (error) {
        try {
          unlinkSync(part);
        } catch (cleanupError) {
          if ((cleanupError as NodeJS.ErrnoException).code !== "ENOENT") throw cleanupError;
        }
        throw error;
      }
    },
    listDirs(path) {
      try {
        return readdirSync(path, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw error;
      }
    },
    exists(path) {
      return existsSync(path);
    },
    writeBytes(path, bytes) {
      writeFileSync(path, bytes, { mode: 0o600 });
    },
    rename(from, to) {
      try {
        linkSync(from, to);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
          throw new Error("Refusing to overwrite existing media file: " + to);
        }
        throw error;
      }
      unlinkSync(from);
    },
    remove(path) {
      try {
        unlinkSync(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    },
  };
}

export function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.filter((line) => line.length > 0);
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
