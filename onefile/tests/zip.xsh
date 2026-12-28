use onefile_zip

type Fixture = {zip: Str}

test writes_reference_zip { |ctx|
  let fixture = json.read(path.absolute(ctx.file)?.parent() / "zip.json")?.require(Fixture)?
  let files = [onefile_zip.File(name: "é/hi.txt", data: "AAEC/w==".base64_decode()?), onefile_zip.File(name: "empty", data: b"")]
  let actual = onefile_zip.build(files, 5, 1700000000000)?
  let expected = fixture.zip.base64_decode()?
  assert actual.len() == expected.len()
  assert actual[0..10] == expected[0..10]
  assert actual[14..53] == expected[14..53]
  assert actual[57..90] == expected[57..90]
  assert actual[94..145] == expected[94..145]
  assert actual[149..] == expected[149..]
}
