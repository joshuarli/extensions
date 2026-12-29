test native_commands_without_node { |ctx|
  let root = path.absolute(ctx.file)?.parent().parent().parent()
  let dl = root / "dl"
  let dir = test.temp_dir(ctx)?
  for words in [["--help"], ["--version"], ["chatgpt", "dedup", "--help"], ["onefile", "--help"], ["apple-notes", "--help"], ["hn", "--help"], ["youtube", "--help"], ["ig", "--help"], ["letterboxd", "--help"], ["oedo", "--help"], ["x", "download", "invalid-name!", "--offline"], ["bad command"]] {
    let got = process.capture(process.command_argv(dl, [dl.display(), @words], cwd: dir, env: {PATH: "/usr/bin:/bin:/sbin", DL_ROOT: dir.display()}, timeout: 20s))?
    if words[0] in ["x", "bad command"] {
      assert got.status.exit_code()? == 2, got.stderr.decode_lossy()
      assert (if words[0] == "x" { "invalid-name!" } else { "bad command" }) in got.stderr.decode_lossy()
    } else {
      assert got.status.ok, got.stderr.decode_lossy()
      assert got.stdout.decode_lossy() != ""
    }
  }
}

test informational_routes_without_node { |ctx|
  let dl = path.absolute(ctx.file)?.parent().parent().parent() / "dl"
  let dir = test.temp_dir(ctx)?
  for words in [["x"], ["x", "--version"], ["x", "lists", "-h"], ["x", "download", "--help"], ["x", "discover", "collect", "-h"], ["chatgpt", "download", "--help"]] {
    let got = process.capture(process.command_argv(dl, [dl.display(), @words], cwd: dir, env: {PATH: "/usr/bin:/bin:/sbin"}, timeout: 20s))?
    assert got.status.ok, got.stderr.decode_lossy()
    assert got.stdout.decode_lossy() != ""
    assert got.stderr.decode_lossy() == ""
  }
}
