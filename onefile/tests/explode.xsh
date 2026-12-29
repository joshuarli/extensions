use explode

type Fixture = {appended: Str, inline: Str, html: Str}
type Unsafe = {archive: Str}

test exports_reference_archives { |ctx|
  let fixture = json.read(path.absolute(ctx.file)?.parent() / "archive.json")?.require(Fixture)?
  tempdir dir {
    for layout in ["appended", "inline"] {
      let encoded = if layout == "appended" { fixture.appended } else { fixture.inline }
      let file = dir / f"{layout}.html"
      file.write(encoded.base64_decode()?)?
      let result = explode.write(file, dir)?
      assert result.read_text()? == fixture.html
      assert (dir / layout / "resources/0.png").read_bytes()?.base64() == "AAEC/w=="
      assert (dir / layout / "nested/hello.txt").read_text()? == "hello ".repeat(30)?
    }
  }
}

test rejects_parent_traversal_before_writing { |ctx|
  let fixture = json.read(path.absolute(ctx.file)?.parent() / "unsafe.json")?.require(Unsafe)?
  tempdir dir {
    let file = dir / "unsafe.html"
    file.write(fixture.archive.base64_decode()?)?
    assert explode.write(file, dir) is Err(_)
    assert !(dir / "escape").exists()?
    assert !(dir / "unsafe").exists()?
  }
}
