use onefile_archive
use onefile_zip

type Fixture = {zip: Str}

test writes_reference_zip { |ctx|
  let fixture = json.read(path.absolute(ctx.file)?.parent() / "zip.json")?.require(Fixture)?
  let files = [onefile_archive.File(mime: "text/plain", name: "é/hi.txt", data: "AAEC/w==".base64_decode()?), onefile_archive.File(mime: "text/plain", name: "empty", data: b"")]
  let actual = onefile_zip.build(files, 5, 1700000000000)?
  let expected = fixture.zip.base64_decode()?
  assert actual.len() == expected.len()
  assert actual[0..10] == expected[0..10]
  assert actual[14..53] == expected[14..53]
  assert actual[57..90] == expected[57..90]
  assert actual[94..145] == expected[94..145]
  assert actual[149..] == expected[149..]
}

test compression_policy {
  let content = b"abcdef".repeat(100)?
  for mime in [" Text/CSS ; charset=utf-8", "image/png"] {
    let file = onefile_archive.File(name: "resource", mime:, data: content)
    let zip = onefile_zip.build([file], 0, 1700000000000)?
    let central = zip.len() - 22 - 46 - 8
    let method = if mime == "image/png" { 0 } else { 8 }
    assert zip.byte_at(8) == method
    assert zip.byte_at(central + 10) == method
    tempdir dir {
      let target = dir / "out"
      archive.extract(zip, target, .Zip, collision: .Refuse, links: .Refuse, special: .Refuse)?
      assert (target / "resource").read_bytes()? == content
    }
  }
}
