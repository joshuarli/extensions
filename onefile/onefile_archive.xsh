##! Reading Onefile archives.

## A resource that the capture could not resolve.
export type Unresolved = {url: Str, reason: Str}
## A resource saved inside the archive.
export type File = {name: Str, mime: Str, data: Bytes}
type MetadataEntry = {name: Str, mime: Str}
## Metadata carried by an archive.
export type Metadata = {sourceUrl: Str, capturedAtMs: Int, unresolved: List[Unresolved], prefixLength: Int?, entries: List[MetadataEntry]}
## A decoded page, its resources, and its metadata.
export type Archive = {html: Str, files: List[File], metadata: Metadata}

pure strip_runtime(html: Str) -> Str {
  let banner = rx"""<div id="onefile-banner" hidden="hidden"></div>""".replace(html, with: "")
  let loader = rx"""(?s)<script id="onefile-loader">.*?</script>""".replace(banner, with: "")
  rx"""(?s)<script id="onefile-metadata" type="application/json">.*?</script>""".replace(loader, with: "")
}

proc is_zip(data: Bytes) -> Bool {
  let listing = archive.list(data, .Zip)
  if listing is Err(_) { return false }
  listing?.collect() is Ok(_)
}

## Decode an appended or portable Onefile archive.
export proc read(data: Bytes) -> Result[Archive, Error] {
  let text = data.decode_lossy()
  let inline = rx"""(?s)<script id="onefile-payload" type="application/base64">(.*?)</script>""".captures(text)
  var payload = data
  var is_inline = false
  if !is_zip(data) {
    if inline.is_empty() { fail "Archive holds neither an appended ZIP nor an inline payload" }
    payload = rx"\s".replace(inline[1], with: "").base64_decode()?
    is_inline = true
  }
  let entries = archive.list(payload, .Zip)?.collect()?
  var result: Archive? = null
  tempdir dir {
    let unpacked = dir / "archive"
    archive.extract(payload, unpacked, .Zip, collision: .Refuse, links: .Refuse, special: .Refuse)?
    let metadata = json.read(unpacked / "metadata.json")?.require(Metadata)?
    var files: List[File] = []
    for entry in entries {
      let name = entry.path.display()
      if name == "metadata.json" { continue }
      var mime = "application/octet-stream"
      for item in metadata.entries { if item.name == name { mime = item.mime } }
      files += [File(name:, mime:, data: (unpacked / name).read_bytes()?)]
    }
    var markup = ""
    if is_inline {
      markup = rx"""(?s)<script id="onefile-payload" type="application/base64">.*?</script>""".replace(text, with: "")
    } else {
      let offset = metadata.prefixLength ?? 0
      if offset <= 0 or offset > data.len() { fail "Archive metadata does not record a payload offset" }
      markup = data[0..offset].decode_lossy()
      var found = false
      for wrapper in ["<!--", "<script type=\"onefile-data\">", "<style type=\"onefile-data\">", "<noframes>", "<noembed>", "<iframe>"] {
        if markup.ends_with(wrapper) {
          markup = markup[0..markup.count_chars() - wrapper.count_chars()]
          found = true
          break
        }
      }
      if !found { fail "Archive payload is not preceded by a known wrapper" }
    }
    result = Archive(html: strip_runtime(markup), files:, metadata:)
  }
  if result == null { fail "Archive was not decoded" }
  result
}
