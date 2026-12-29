##! Assemble the capture payload in resource order and include same-origin modules.

use resources
use onefile_archive

type Reference = {url: Str, kind: Str}
type Script = {url: Str, data: Bytes}

## The page script's JSON contract.
export type Payload = {pageUrl: Str, title: Str, capturedAtMs: Int, pageHtml: Str, resources: List[Reference], unresolved: List[onefile_archive.Unresolved]}

pure script_name(url: Str) -> Result[Str, Error] {
  let path = net.parse_url(url)?.path
  if "%" in rx"%[a-fA-F0-9]{2}".replace(path, with: "") { fail "Invalid path escape" }
  let parts = [part for part in path.percent_decode()?.split("/") if part not in ["", "."]]
  let name = parts.join("/")
  if name in ["", "index.html", "metadata.json"] or ".." in parts or "\\" in name or rx"[\x00-\x1f]".matches(name) { fail "Unsafe script path" }
  name
}

pure substitute(html: Str, names: Map[Str]) -> Str {
  var offset = 0
  let parts: List[Str] = collect {
    for token in rx"onefile-resource-[0-9]+".find(html) {
      yield html.byte_slice(offset, token.start - offset)
      yield names.get(token.text) ?? token.text
      offset = token.end
    }
    yield html.byte_slice(offset)
  }
  parts.join("")
}

pure imports(data: Bytes) -> List[Str] {
  let pattern = rx"""(?:(?:import|export)[\w$*{},\s]*?\s*from\s*|(?:^|[^A-Za-z0-9_$])import\s*|import\s*\(\s*|new\s+URL\(\s*)['"]([^'"]+)['"]"""
  [pattern.captures(found.text)[1] for found in pattern.find(data.decode_lossy())]
}

## Resolve the capture references using only the origin admitted by the driver.
export proc build(payload: Payload, origin: Str) -> Result[onefile_archive.Archive, Error] {
  var files: List[onefile_archive.File] = []
  var missing = payload.unresolved
  var names: Map[Str] = {}
  var scripts: List[Script] = []
  var saved: Map[Bool] = {}
  for ref in payload.resources {
    guard ref.kind in ["script", "stylesheet", "image", "font"] else { fail "Unknown resource kind" }
  }
  var offset = 0
  while offset < payload.resources.len() {
    let end = if offset + 6 < payload.resources.len() { offset + 6 } else { payload.resources.len() }
    let batch = payload.resources[offset..end]
    let copies = resources.fetch([ref.url for ref in batch], origin)?
    for i in range(batch.len()) {
      let ref = batch[i]
      let url = ref.url
      let token = f"onefile-resource-{offset + i}"
      let asset = copies[i].asset
      if asset == null {
        if ref.kind != "script" { names[token] = "onefile-missing" }
        missing += [onefile_archive.Unresolved(url:, reason: copies[i].reason)]
        continue
      }
      var name = resources.name(offset + i, url, asset.mime)?
      if ref.kind == "script" {
        let path = script_name(url)
        if path is Err(_) {
          missing += [onefile_archive.Unresolved(url:, reason: "unsupported script path")]
          continue
        }
        name = path?
        scripts += [Script(url:, data: asset.data)]
      } else {
        names[token] = name
      }
      if name in saved {
        missing += [onefile_archive.Unresolved(url:, reason: "duplicate archive path")]
        continue
      }
      saved[name] = true
      files += [onefile_archive.File(name:, mime: asset.mime, data: asset.data)]
    }
    offset = end
  }
  var walked = 0
  while !scripts.is_empty() {
    let current = scripts[scripts.len() - 1]
    scripts = scripts[..scripts.len() - 1]
    if walked >= 256 {
      missing += [onefile_archive.Unresolved(url: current.url, reason: "module dependency limit exceeded")]
      break
    }
    walked += 1
    let base = net.parse_url(current.url)?
    for specifier in imports(current.data) {
      let parsed = net.parse_url(specifier, current.url)
      if parsed is Err(_) {
        missing += [onefile_archive.Unresolved(url: specifier, reason: "unresolvable module specifier")]
        continue
      }
      let resolved = parsed?
      continue when resolved.origin != base.origin
      let url = resolved.href
      let path = script_name(url)
      if path is Err(_) {
        missing += [onefile_archive.Unresolved(url:, reason: "unsupported module path")]
        continue
      }
      let name = path?
      continue when name in saved
      let copy = resources.fetch([url], origin)?[0]
      let asset = copy.asset
      if asset == null {
        missing += [onefile_archive.Unresolved(url:, reason: copy.reason)]
        continue
      }
      saved[name] = true
      files += [onefile_archive.File(name:, mime: asset.mime, data: asset.data)]
      scripts += [Script(url:, data: asset.data)]
    }
  }
  let metadata = onefile_archive.Metadata(sourceUrl: payload.pageUrl, capturedAtMs: payload.capturedAtMs, unresolved: missing, prefixLength: null, entries: [])
  onefile_archive.Archive(html: substitute(payload.pageHtml, names), files:, metadata:)
}
