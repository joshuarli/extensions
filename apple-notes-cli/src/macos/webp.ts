import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Effect, Schema } from "effect";

const run = promisify(execFile),
  WEBP_QUALITY = "85",
  MAX_EDGE_PIXELS = "8000",
  /** cwebp ignores the rotation a camera records and cannot read HEIC, so macOS redraws the picture first. */
  REDRAW_SCRIPT = `ObjC.import("ImageIO");
ObjC.bindFunction("CGImageSourceCreateThumbnailAtIndex", ["void *", ["void *", "unsigned long", "id"]]);
ObjC.bindFunction("CGImageDestinationAddImage", ["void", ["void *", "void *", "id"]]);
function run([input, output, edge]) {
  const source = $.CGImageSourceCreateWithURL($.NSURL.fileURLWithPath(input), null),
    image = $.CGImageSourceCreateThumbnailAtIndex(source, 0, $({
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: Number(edge),
    })),
    destination = $.CGImageDestinationCreateWithURL($.NSURL.fileURLWithPath(output), $("public.png"), 1, null);
  $.CGImageDestinationAddImage(destination, image, $());
  if (!$.CGImageDestinationFinalize(destination)) throw new Error("The picture cannot be read.");
}`;

export class PictureError extends Schema.TaggedError<PictureError>()("PictureError", { message: Schema.String }) {}

export const checkCwebp: Effect.Effect<void, PictureError> = Effect.tryPromise({
  try: (signal) => run("cwebp", ["-version"], { signal }),
  catch: () => new PictureError({ message: "This import needs cwebp. Install it with: brew install webp" }),
});

/** Converts a picture that Notes put into the text as a data address. */
export function dataUrlToWebp(address: string): Effect.Effect<Blob, PictureError> {
  const [, type, data] = /^data:(image\/[\w.+-]+);base64,(.+)$/su.exec(address) ?? [];
  if (!type || !data) return Effect.fail(unconverted());
  const original = Buffer.from(data, "base64");
  if (type === "image/webp") return Effect.succeed(new Blob([original], { type }));
  return Effect.acquireUseRelease(
    Effect.tryPromise({ try: () => mkdtemp(join(tmpdir(), "apple-notes-")), catch: unconverted }),
    (directory) => Effect.tryPromise({ try: (signal) => convert(original, directory, signal), catch: unconverted }),
    (directory) => Effect.promise(() => rm(directory, { recursive: true, force: true })),
  );
}

async function convert(original: Buffer, directory: string, signal: AbortSignal): Promise<Blob> {
  const input = join(directory, "original"),
    png = join(directory, "upright.png"),
    webp = join(directory, "picture.webp");
  await writeFile(input, original, { signal });
  await run("osascript", ["-l", "JavaScript", "-e", REDRAW_SCRIPT, input, png, MAX_EDGE_PIXELS], { signal });
  await run("cwebp", ["-quiet", "-q", WEBP_QUALITY, png, "-o", webp], { signal });
  return new Blob([await readFile(webp)], { type: "image/webp" });
}

function unconverted(): PictureError {
  return new PictureError({ message: "A picture could not be converted." });
}
