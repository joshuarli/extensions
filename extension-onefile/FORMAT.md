# Format

A `.u.zip.html` file renders as a page and extracts as a ZIP. This document describes the bytes so you can validate or recover them without the extension.

## Layout

The default **appended** layout holds three parts in order:

1. The saved page (HTML). It ends with the banner slot, the loader script, the archive index script, and the opening of one wrapper tag.
2. The ZIP bytes. Text entries such as HTML, CSS, JavaScript, JSON, and SVG use DEFLATE (method 8) when that is smaller; every other entry is stored (method 0).
3. The wrapper close tag.

The ZIP starts at byte `prefixLength` and uses file-absolute offsets, so `unzip -t` passes directly.

The opt-in **inline** layout holds the same page and the same ZIP, but the ZIP is base64-encoded inside `<script id="onefile-payload" type="application/base64">` after `</html>`. It opens with images in any browser under `file://`, at the cost of a third more bytes for the payload and no direct `unzip` support (decode the payload first; see [Portable archive](#portable-archive)).

## ZIP entries

- `resources/<index>.<ext>`: captured images, fonts, and imported stylesheets, byte-identical to the download. The extension in the name follows the served MIME type.
- `<origin-path>`: same-origin scripts, stored at their origin paths (for example `startup.js`, `vendor/garden-art.js`, `material-worker.js`) so ES-module specifiers, dynamic `import()`, `new URL(..., import.meta.url)`, and module workers resolve unchanged when the archive re-runs the page.
- `metadata.json`: the manifest below.

`prefixLength` is the byte length of part 1. Slice the file at that offset to recover a plain ZIP.

## metadata.json

- `generator`: always `extension-onefile`.
- `layout`: `appended` or `inline`.
- `sourceUrl`: the saved tab URL.
- `capturedAtMs`: save time in milliseconds.
- `prefixLength`: byte offset where the payload starts. Present in appended archives; absent from inline archives.
- `entries`: one object per resource entry with `name`, `mime`, `size`, and `crc32`.
- `unresolved`: resources the capture could not reach, each with `url` and `reason`.

## Archive index

The prefix carries `<script id="onefile-metadata" type="application/json">` with `sourceUrl`, `capturedAtMs`, `unresolvedTotal`, a 25-item `unresolvedSample`, and entry names with MIME types. Angle brackets are `\u003c`-escaped so the block never breaks parsing.

## Loader behavior

The loader reads its own bytes from the inline `<script id="onefile-payload">` element when present. Otherwise it requests the archive URL over `http(s)`; with those bytes it extracts each entry, mints a blob URL per MIME type, and swaps the `resources/` references in place. When byte access is blocked (clean `file://` on an appended archive), it shows the banner with source, timestamp, and missing-file count, and swaps images for placeholders. The banner element is `<div id="onefile-banner">`.

## Portable archive

`onefile save --portable` writes `Title (YYYY-MM-DD HH-MM-SS).portable.html` with the inline layout: one file that renders images from `file://` in every current browser without a local server. The payload is still the same ZIP, so it decodes to an archive whose entries are byte-identical. Expect roughly a third more bytes for the payload than the appended layout, and no `unzip`-and-go recovery:

```sh
perl -0777 -ne 'print $1 if m{<script id="onefile-payload"[^>]*>(.*?)</script>}s' \
  "Page Title (2026-10-27 15-30-00).portable.html" | base64 -d > archive.zip
unzip -t archive.zip
```

## Exploded export

`onefile explode <archive> [--out DIR]` writes a folder instead of a file: the page HTML with the loader, metadata, banner, and payload removed, plus every archive entry at its path (`resources/<index>.<ext>`, origin-path scripts). `resources/` references resolve natively, so the export renders in any browser from `file://` with no JavaScript dependency. Bytes are identical to the archive's entries.

```sh
onefile explode "Page Title (2026-10-27 15-30-00).u.zip.html" --out ./exported
# ./exported/Page Title (2026-10-27 15-30-00)/Page Title (2026-10-27 15-30-00).html
# ./exported/Page Title (2026-10-27 15-30-00)/resources/0.webp
```

## Repack

`onefile repack <archive> [--out DIR] [--portable]` rewrites an archive in the layout you choose. It explodes the input in memory and rebuilds it, preserving the page markup, every entry's bytes and MIME type, and the metadata (`sourceUrl`, `capturedAtMs`, `unresolved`). Without `--portable` it writes an appended archive; with it, an inline one. The output keeps the input's base name and swaps the suffix, so `Page (…).html` becomes `Page (…).portable.html`.

## Scripts

The archive always runs JavaScript — the loader is a script — so capture keeps the page's scripts, unlike the no-JavaScript world it replaces. Same-origin `<script src>` elements are archived at their origin paths, and the capture walks their module graph (static imports, dynamic `import()`, and `new URL(...)` specifiers up to 256 modules), archiving each same-origin module at its origin path too. The page's own boot code then re-runs at open, which is what reproduces animation, scripted layout, and canvas scenes rather than freezing the capture-time frame. Canvases are kept as canvases, not replaced with image snapshots. Fragment-only CSS references such as `url(#material-0)` stay verbatim; absolute same-document fragment references are normalized to the same form, and foreign-file fragment references keep their fragment.

Cross-origin `<script src>` elements are never archived; they stay hotlinks, exactly as on the live page. `<noscript>` content is dropped at capture, because the archive always has scripting enabled — the loader is a script — which is what governs `<noscript>` in a live browser.

Two consequences. First, a server that serves archive entries at their origin paths (like `laputa-systems/srv`) is required for script archives to boot; a plain static server 404s the module graph and the page falls back to whatever its own failure path shows. Second, ES modules and `fetch` are CORS-blocked on `file://`, so on `file://` a script archive shows the page's static markup with image placeholders, never the animation. Save while the page is in any state; the intro or boot sequence re-runs from the archived state on open.

## Limits

Entry counts, sizes, and offsets must fit 32-bit ZIP fields; anything larger fails loudly before writing. The wrapper is the first of `<!--`, `script`, `style`, `noframes`, `noembed`, `iframe` whose terminator is absent from the ZIP bytes; if none fits, the build fails instead of emitting an unparseable file.
