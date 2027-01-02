test native_commands_without_node { |ctx|
  let root = path.absolute(ctx.file)?.parent().parent().parent()
  let dl = root / "dl"
  let dir = test.temp_dir(ctx)?
  for words in [["--help"], ["--version"], ["chatgpt", "--help"], ["onefile", "--help"], ["apple-notes", "--help"], ["hn", "--help"], ["youtube", "--help"], ["ig", "--help"], ["letterboxd", "--help"], ["oedo", "--help"], ["resolve", "--help"], ["x", "download", "invalid-name!", "--offline"], ["x", "invalid-name!"], ["bad command"]] {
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

test addresses_reach_their_command { |ctx|
  let dl = path.absolute(ctx.file)?.parent().parent().parent() / "dl"
  let dir = test.temp_dir(ctx)?
  let cases = [
    {word: "https://youtu.be/dQw4w9WgXcQ", code: 0, shown: "youtube download"},
    {word: "https://news.ycombinator.com/item?id=1", code: 0, shown: "dl hn"},
    {word: "https://example.com/", code: 0, shown: "dl onefile"},
  ]
  for item in cases {
    let got = process.capture(process.command_argv(dl, [dl.display(), item.word, "--help"], cwd: dir, env: {PATH: "/usr/bin:/bin:/sbin"}, timeout: 20s))?
    assert got.status.exit_code()? == item.code, got.stderr.decode_lossy()
    assert item.shown in got.stdout.decode_lossy()
  }
  let channel = process.capture(process.command_argv(dl, [dl.display(), "https://www.youtube.com/@someone"], cwd: dir, env: {PATH: "/usr/bin:/bin:/sbin"}, timeout: 20s))?
  assert channel.status.exit_code()? == 2
  assert "video or playlist" in channel.stderr.decode_lossy()
}

test informational_routes_without_node { |ctx|
  let dl = path.absolute(ctx.file)?.parent().parent().parent() / "dl"
  let dir = test.temp_dir(ctx)?
  for words in [["x"], ["x", "--version"], ["x", "lists", "-h"], ["x", "download", "--help"], ["x", "discover", "collect", "-h"], ["chatgpt", "download", "--help"], ["x", "@jack", "--help"]] {
    let got = process.capture(process.command_argv(dl, [dl.display(), @words], cwd: dir, env: {PATH: "/usr/bin:/bin:/sbin"}, timeout: 20s))?
    assert got.status.ok, got.stderr.decode_lossy()
    assert got.stdout.decode_lossy() != ""
    assert got.stderr.decode_lossy() == ""
  }
}

test public_entries_with_a_failing_node_shim { |ctx|
  let root = path.absolute(ctx.file)?.parent().parent().parent()
  let dl = root / "dl"
  let dir = test.temp_dir(ctx)?
  let bin = dir / "bin"
  bin.mkdir(parents: true)?
  let marker = dir / "node-invoked"
  (bin / "node").write("#!/bin/sh\ntouch '" + marker.display() + "'\necho 'node is forbidden' >&2\nexit 99\n", mode: 0o755)
  let env = {PATH: bin.display() + ":/usr/bin:/bin:/sbin", DL_ROOT: dir.display(), DL_XSH: ""}
  let commands = [
    ["--help"], ["--version"], ["help"],
    ["x", "--help"], ["x", "--version"], ["x", "lists", "-h"], ["x", "download", "--help"],
    ["x", "discover", "collect", "-h"], ["x", "discover", "report", "--help"],
    ["onefile", "--help"], ["youtube", "--help"], ["chatgpt", "--help"],
    ["chatgpt", "download", "--help"],
    ["ig", "--help"], ["letterboxd", "--help"], ["oedo", "--help"], ["resolve", "--help"],
    ["hn", "--help"], ["apple-notes", "--help"],
    ["x", "download", "invalid-name!", "--offline"], ["x", "invalid-name!"], ["bad command"],
  ]
  for words in commands {
    let got = process.capture(process.command_argv(dl, [dl.display(), @words], cwd: dir, env:, timeout: 20s))?
    if words in [["x", "download", "invalid-name!", "--offline"], ["x", "invalid-name!"], ["bad command"]] {
      assert got.status.exit_code()? == 2, words.join(" ") + ": " + got.stderr.decode_lossy()
    } else {
      assert got.status.ok, words.join(" ") + ": " + got.stderr.decode_lossy()
      assert got.stdout.decode_lossy() != "", words.join(" ")
    }
    assert !marker.exists()?, "node was invoked by: " + words.join(" ")
  }
}
