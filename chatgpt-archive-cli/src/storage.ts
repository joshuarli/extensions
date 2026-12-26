import {
  appendFileSync,
  createReadStream,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

export interface ArchiveFs {
  mkdir(path: string): void;
  readText(path: string): string | null;
  /** Stream lines without materializing the whole file. */
  readLines(path: string): AsyncIterable<string>;
  appendText(path: string, text: string): void;
  writeText(path: string, text: string): void;
  writeAtomicText(path: string, text: string): void;
  listDirs(path: string): readonly string[];
  exists(path: string): boolean;
  writeBytes(path: string, bytes: Uint8Array): void;
  rename(from: string, to: string): void;
  /** Publish a derived file, replacing any previous version. */
  replace(from: string, to: string): void;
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
      const stream = createReadStream(path, { encoding: "utf8" });
      let buffer = "";
      for await (const chunk of stream) {
        buffer += chunk as string;
        let newline = buffer.indexOf("\n");
        while (newline !== -1) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          if (line !== "") yield line;
          newline = buffer.indexOf("\n");
        }
      }
      if (buffer !== "") yield buffer;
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
    replace(from, to) {
      renameSync(from, to);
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
