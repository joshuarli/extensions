const illegalNamePattern = /[<>:"/\\|?*\u0000-\u001f]/g,
  trailingDotsSpaces = /[. ]+$/u,
  maxBaseLength = 180;

function sanitizeTitleForFilename(title: string): string {
  const cleaned = title.replace(illegalNamePattern, "").replace(/\s+/g, " ").trim().replace(trailingDotsSpaces, "");
  if (cleaned === "") return "Untitled page";
  return cleaned.length > maxBaseLength ? cleaned.slice(0, maxBaseLength).trimEnd() : cleaned;
}

function formatSaveTimestamp(now: Date): string {
  const part = (value: number, width: number): string => String(value).padStart(width, "0");
  return `${now.getFullYear()}-${part(now.getMonth() + 1, 2)}-${part(now.getDate(), 2)} ${part(now.getHours(), 2)}-${part(now.getMinutes(), 2)}-${part(now.getSeconds(), 2)}`;
}

export type ArchiveKind = "appended" | "portable";

export function buildArchiveFilename(title: string, now: Date, kind: ArchiveKind = "appended"): string {
  const suffix = kind === "portable" ? ".portable.html" : ".u.zip.html";
  return `${sanitizeTitleForFilename(title)} (${formatSaveTimestamp(now)})${suffix}`;
}

const mimeExtensions: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "image/avif": "avif",
  "image/x-icon": "ico",
  "image/bmp": "bmp",
  "font/woff2": "woff2",
  "font/woff": "woff",
  "font/ttf": "ttf",
  "font/otf": "otf",
  "text/css": "css",
};

export function resourceEntryName(index: number, url: string, mime: string): string {
  const fromMime = mimeExtensions[mime.toLowerCase()];
  if (fromMime) return `resources/${index}.${fromMime}`;
  const fromPath = (() => {
    try {
      const tail = new URL(url).pathname.split("/").pop() ?? "",
        dot = tail.lastIndexOf(".");
      if (dot < 0) return null;
      const extension = tail.slice(dot + 1).toLowerCase();
      return /^[a-z0-9]{1,8}$/u.test(extension) ? extension : null;
    } catch {
      return null;
    }
  })();
  return `resources/${index}.${fromPath ?? "bin"}`;
}

export function originPathName(url: string): string | null {
  try {
    const path = new URL(url).pathname.replace(/^\/+/u, "");
    if (path === "") return null;
    const decoded = decodeURIComponent(path);
    const segments = decoded.split("/").filter((segment) => segment !== "" && segment !== ".");
    if (segments.some((segment) => segment === "..")) return null;
    const name = segments.join("/");
    return name === "" ? null : name;
  } catch {
    return null;
  }
}
