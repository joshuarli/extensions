##! Assemble a real article with the same 64 members in each sample.

use onefile_archive
use polyglot

let page = p"extension-onefile/test/fixtures/article.html".read_text()?
let loader = p"dist/extension-suite/inject/onefile/loader.js".read_text()?
let meta = onefile_archive.Metadata(sourceUrl: "http://fixture.local/article.html", capturedAtMs: 1700000000000, unresolved: [], prefixLength: null, entries: [])
let samples: List[Map[Int]] = collect {
  for iteration in range(5) {
    let files = [onefile_archive.File(name: f"resources/{i}.bin", mime: "image/png", data: bytes.pack_le(i, 1)?.repeat(4096)?) for i in range(64)]
    let content = polyglot.build(onefile_archive.Archive(html: page, files:, metadata: meta), loader, false)?
    let entries = archive.list(content, .Zip)?.collect()?
    guard "paragraph 199" in content.decode_lossy().lower() else { eprint "article marker missing from archive"; exit 1 }
    guard entries.len() == files.len() + 1 else { eprint "archive lost resource entries"; exit 1 }
    yield {bytes: content.len(), resources: files.len(), entries: entries.len(), work: files.len()}
  }
}
fp"{args[0]}".write_atomic(json.encode({name: "onefile-assemble", samples})? + "\n")?
