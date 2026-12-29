##! Convert images embedded in Notes HTML into WebP.

## The image cannot be converted or the required encoder is missing.
export error PictureError = Invalid | MissingEncoder

# cwebp ignores camera orientation and cannot read HEIC. ImageIO applies the transform first.
const REDRAW = r"""ObjC.import("ImageIO");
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
}"""

## Ensure the macOS picture encoder is present before starting an import.
export proc check_encoder() -> Result[Unit, Error] {
  let check = process.capture(process.command_argv("cwebp", ["cwebp", "-version"], accept: [0]))
  if check is Err(_) { return Err(PictureError.MissingEncoder("This import needs cwebp. Install it with: brew install webp")) }
  Ok(())
}

proc convert(source: Str) -> Result[Bytes, Error] {
  let data = rx"(?s)^data:(image/[a-zA-Z0-9_.+-]+);base64,(.+)$".captures(source)
  if data.is_empty() { fail "Expected an image data URL." }
  let original = rx"\s+".replace(data[2], with: "").base64_decode()?
  return original when data[1] == "image/webp"
  var result = b""
  tempdir dir {
    let input = dir / "original"
    let png = dir / "upright.png"
    let webp = dir / "picture.webp"
    input.write(original, mode: 0o600)
    let _ = process.capture(process.command_argv("osascript", ["osascript", "-l", "JavaScript", "-e", REDRAW, input, png, "8000"], accept: [0]))?
    let _ = process.capture(process.command_argv("cwebp", ["cwebp", "-quiet", "-q", "85", png, "-o", webp], accept: [0]))?
    result = webp.read_bytes()?
  }
  result
}

## Preserve existing WebP bytes. Never include the source data in failure reports.
export proc to_webp(source: Str) -> Result[Bytes, Error] {
  if let Ok(data) = convert(source) { return data }
  Err(PictureError.Invalid("A picture could not be converted."))
}
