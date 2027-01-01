type Fixture = {appended: Str, html: Str}

test explode_command { |ctx|
  let repo = path.absolute(ctx.file)?.parent().parent().parent()
  let fixture = json.read(repo / "onefile/tests/archive.json")?.require(Fixture)?
  let runner = repo / "xsh/run"
  let entry = repo / "onefile/main.xsh"
  tempdir dir {
    let input = dir / "saved file.u.zip.html"
    input.write(fixture.appended.base64_decode()?)?
    let output = run.capture --text $runner $entry explode $input --out $dir
    assert output.status.ok
    let page = dir / "saved file/saved file.html"
    assert output.stdout == f"{page}\n"
    assert output.stderr == ""
    assert page.read_text()? == fixture.html
    let packed = run.capture --text $runner $entry repack $input --portable
    assert packed.status.ok, packed.stderr
    let portable = dir / "saved file.portable.html"
    assert packed.stdout == f"{portable}\n"
    let rebuilt = run.capture --text $runner $entry repack $portable
    assert rebuilt.status.ok, rebuilt.stderr
    assert rebuilt.stdout == f"{input}\n"
    let reference = repo / "onefile/tests/read-built.mjs"
    let checked = run.capture --text node $reference $portable $input
    assert checked.status.ok, checked.stderr
  }
  let invalid = run.capture --text $runner $entry explode --out
  assert invalid.status.exit_code()? == 2
  assert invalid.stderr == "onefile: Missing value for --out\nTry onefile --help.\n"
}

test bare_url_is_save_and_help_lists_it { |ctx|
  let repo = path.absolute(ctx.file)?.parent().parent().parent()
  let runner = repo / "xsh/run"
  let entry = repo / "onefile/main.xsh"
  let help = run.capture --text $runner $entry --help
  assert "  dl onefile <url> [options]" in help.stdout, help.stdout
  let unknown = run.capture --text $runner $entry bogus
  assert unknown.status.exit_code()? == 2
  assert unknown.stderr == "onefile: Unknown command: bogus\nTry onefile --help.\n"
  let bad_flag = run.capture --text $runner $entry https://example.com --bogus
  assert bad_flag.status.exit_code()? == 2
  assert bad_flag.stderr == "onefile: Unknown option: --bogus\nTry onefile --help.\n"
}
