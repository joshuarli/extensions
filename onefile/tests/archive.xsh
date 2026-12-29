use onefile_archive

type Unresolved = {url: Str, reason: Str}
type File = {name: Str, mime: Str, data: Str}
type Fixture = {appended: Str, inline: Str, html: Str, sourceUrl: Str, capturedAtMs: Int, unresolved: List[Unresolved], files: List[File]}

test reads_reference_archives { |ctx|
  let fixture = json.read(path.absolute(ctx.file)?.parent() / "archive.json")?.require(Fixture)?
  for encoded in [fixture.appended, fixture.inline] {
    let actual = onefile_archive.read(encoded.base64_decode()?)?
    assert actual.html == fixture.html
    assert actual.metadata.sourceUrl == fixture.sourceUrl
    assert actual.metadata.capturedAtMs == fixture.capturedAtMs
    assert actual.metadata.unresolved == fixture.unresolved
    assert actual.files.len() == fixture.files.len()
    for i in range(actual.files.len()) {
      assert actual.files[i].name == fixture.files[i].name
      assert actual.files[i].mime == fixture.files[i].mime
      assert actual.files[i].data == fixture.files[i].data.base64_decode()?
    }
  }
}
