use onefile_archive
use polyglot

type Fixture = {appended: Str}

test reference_reads_rebuilt_layouts { |ctx|
  let repo = path.absolute(ctx.file)?.parent().parent().parent()
  let fixture = json.read(repo / "onefile/tests/archive.json")?.require(Fixture)?
  let original = onefile_archive.read(fixture.appended.base64_decode()?)?
  let loader = (repo / "onefile/loader.js").read_text()?
  tempdir dir {
    let appended = dir / "appended.html"
    let inline = dir / "inline.html"
    appended.write(polyglot.build(original, loader, false)?)?
    inline.write(polyglot.build(original, loader, true)?)?
    let reference = repo / "onefile/tests/read-built.mjs"
    let result = run.capture --text node $reference $appended $inline
    assert result.status.ok, result.stderr
  }
}
