##! Build Onefile HTML and ZIP layouts.

use onefile_archive
use onefile_zip

type IndexEntry = {name: Str, mime: Str}
type StoredEntry = {name: Str, mime: Str, size: Int, crc32: Int}
type Wrapper = {open: Str, close: Str, forbidden: List[Str]}

pure insert(text: Str, offset: Int, addition: Str) -> Str {
  let encoded = bytes.from_text(text)
  bytes.concat([encoded[0..offset], bytes.from_text(addition), encoded[offset..]]).decode_lossy()
}

pure page(archive: onefile_archive.Archive, loader: Str) -> Result[Str, Error] {
  let entries = [IndexEntry(name: file.name, mime: file.mime) for file in archive.files]
  let meta = archive.metadata
  let sample = if meta.unresolved.len() > 25 { meta.unresolved[0..25] } else { meta.unresolved }
  let index = {sourceUrl: meta.sourceUrl, capturedAtMs: meta.capturedAtMs, unresolvedTotal: meta.unresolved.len(), unresolvedSample: sample, entries}
  let slot = "<script id=\"onefile-metadata\" type=\"application/json\">" + json.encode(index)?.replace("<", with: "\\u003c") + "</script>"
  let head = rx"(?i)<head[^>]*>".find(archive.html)
  var html = if head.is_empty() { slot + archive.html } else { insert(archive.html, head[0].end, slot) }
  let markers = "<div id=\"onefile-banner\" hidden=\"hidden\"></div><script id=\"onefile-loader\">\n" + loader + "\n</script>"
  let body = rx"(?i)</body\s*>".find(html)
  let ending = rx"(?i)</html\s*>".find(html)
  if !body.is_empty() { html = insert(html, body[0].start, markers) } else if !ending.is_empty() { html = insert(html, ending[0].start, markers) } else { html += markers }
  html
}

proc metadata(archive: onefile_archive.Archive, layout: Str, prefix: Int?) -> Result[Str, Error] {
  let meta = archive.metadata
  let entries = [StoredEntry(name: file.name, mime: file.mime, size: file.data.len(), crc32: hash.crc32(file.data)) for file in archive.files]
  var result: Map[Any] = {generator: "extension-onefile", sourceUrl: meta.sourceUrl, capturedAtMs: meta.capturedAtMs, layout, entries, unresolved: meta.unresolved}
  if prefix != null { result["prefixLength"] = prefix }
  json.encode(result)
}

proc payload(archive: onefile_archive.Archive, layout: Str, prefix: Int) -> Result[Bytes, Error] {
  var files = [onefile_zip.File(name: file.name, data: file.data) for file in archive.files]
  let saved = metadata(archive, layout, if layout == "appended" { prefix } else { null })?
  files += [onefile_zip.File(name: "metadata.json", data: bytes.from_text(saved))]
  onefile_zip.build(files, prefix, archive.metadata.capturedAtMs)
}

## Rebuild the decoded archive in the requested layout.
export proc build(archive: onefile_archive.Archive, loader: Str, portable: Bool) -> Result[Bytes, Error] {
  let html = page(archive, loader)?
  if portable {
    let encoded = payload(archive, "inline", 0)?.base64()
    var lines: List[Str] = []
    var offset = 0
    while offset < encoded.count_chars() {
      let end = if offset + 76 > encoded.count_chars() { encoded.count_chars() } else { offset + 76 }
      lines += [encoded[offset..end]]
      offset = end
    }
    return bytes.from_text(html + "<script id=\"onefile-payload\" type=\"application/base64\">\n" + lines.join("\n") + "\n</script>")
  }
  let wrappers = [
    Wrapper(open: "<!--", close: "-->", forbidden: ["<!--", "-->", "--!>"]),
    Wrapper(open: "<script type=\"onefile-data\">", close: "</script>", forbidden: ["</script"]),
    Wrapper(open: "<style type=\"onefile-data\">", close: "</style>", forbidden: ["</style"]),
    Wrapper(open: "<noframes>", close: "</noframes>", forbidden: ["</noframes"]),
    Wrapper(open: "<noembed>", close: "</noembed>", forbidden: ["</noembed"]),
    Wrapper(open: "<iframe>", close: "</iframe>", forbidden: ["</iframe"]),
  ]
  for wrapper in wrappers {
    let prefix = bytes.from_text(html + wrapper.open)
    let zipped = payload(archive, "appended", prefix.len())?
    let lower = zipped.decode_lossy().lower()
    var safe = true
    for forbidden in wrapper.forbidden { if forbidden in lower { safe = false } }
    if safe { return bytes.concat([prefix, zipped, bytes.from_text(wrapper.close)]) }
  }
  fail "No HTML wrapper hides this archive without breaking parsing."
}
