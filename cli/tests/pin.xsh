test refreshes_only_complete_runtime_releases { |ctx|
  let root = path.absolute(ctx.file)?.parent().parent().parent()
  let dir = test.temp_dir(ctx, name: "pins")?
  for name in ["bootstrap", "scripts", "xsh"] { (dir / name).mkdir() }
  (dir / "scripts/pin-xsh.xsh").write((root / "scripts/pin-xsh.xsh").read_text()?)
  (dir / "gh").write("#!/bin/sh\nexec /bin/cat release.json\n", mode: 0o700)
  let runtime = dir / "xsh/runtime.lock"
  let checker = dir / "bootstrap/xsht-runtime.lock"
  let tasks = dir / "bootstrap/buildlib-tasks.lock"
  let expected = (root / "xsh/runtime.lock").read_text()?
  let tools = (root / "bootstrap/xsht-runtime.lock").read_text()?
  let revision = expected.lines()[0].split(" ")[4]
  let assets = [asset(line)? for line in (expected + tools).lines()]
  let binary = e"DL_XSH"?
  for variant in ["missing", "duplicate", "digest", "url", "complete"] {
    var entries = assets
    if variant == "missing" { entries = entries[..-1] }
    if variant == "duplicate" { entries += [entries[0]] }
    if variant == "digest" { entries[0].digest = "sha256:0" }
    if variant == "url" { entries[0].url = "https://example.org/wrong" }
    (dir / "release.json").write(json.encode({tagName: f"release-{revision}", assets: entries})?)
    runtime.write("old\n")
    checker.write("previous\n")
    tasks.write("old\narchive unchanged\n")
    let child = process.capture(process.command_argv(binary, [binary, "scripts/pin-xsh.xsh", "--", revision], cwd: dir, env: {PATH: dir}))?
    let valid = variant == "complete"
    assert child.status.ok == valid, child.stderr.decode_lossy()
    assert runtime.read_text()? == (if valid { expected } else { "old\n" })
    assert checker.read_text()? == (if valid { tools } else { "previous\n" })
    assert tasks.read_text()? == runtime.read_text()? + "archive unchanged\n"
  }
}

type Asset = {name: Str, url: Str, state: Str, size: Int, digest: Str}
pure asset(line: Str) -> Result[Asset, Error] {
  let columns = line.split(" ")
  let url = columns[1]
  Asset(name: url.split("/")[-1], url:, state: "uploaded", size: columns[2] as Int, digest: f"sha256:{columns[3]}")
}
