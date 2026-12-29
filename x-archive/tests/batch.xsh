##! Mixed-batch execution against stub children.

proc stub_profile(dir: Path, code: Int) {
  (dir / "profile.xsh").write(f"""##! stub profile child
let log = e"DL_X_STUB_LOG"?
let prior = if fp"{{log}}".exists()? {{ fp"{{log}}".read_text()? }} else {{ "" }}
fp"{{log}}".write(prior + args.join(" ") + "\\n")
exit {code}
""")
}

proc stub_self(dir: Path, failures: Str) {
  (dir / "self.xsh").write(f"""##! stub self child
let log = e"DL_X_STUB_LOG"?
let prior = if fp"{{log}}".exists()? {{ fp"{{log}}".read_text()? }} else {{ "" }}
fp"{{log}}".write(prior + "self\\n")
let path = e"X_ARCHIVE_SUMMARY_FILE"?
let failures: List[Str] = {failures}
let item = {{folder: "bookmarks", jsonFile: "posts.json", posts: 1, mediaTotal: 0, mediaDownloaded: 0, mediaFailed: 0, mediaSkipped: 0, archiveHtml: null, failures, collectionReason: "complete"}}
fp"{{path}}".write(json.encode([item])?)
""")
}

proc stub_lists(dir: Path) {
  (dir / "lists.xsh").write("""##! stub lists child
let path = e"X_ARCHIVE_SUMMARY_FILE"?
fp"{path}".write(json.encode({folder: "social-2026-11-25", following: 2, followers: 3, reason: "Following:complete, Followers:complete"})?)
""")
}

type Ran = {code: Int, out: Str, err: Str}

proc run_main(binary: Str, dir: Path, log: Path, words: List[Str]) -> Result[Ran, Error] {
  let env = {DL_X_PROFILE_CMD: f"{binary} {(dir / "profile.xsh").display()}", DL_X_SELF_CMD: f"{binary} {(dir / "self.xsh").display()}", DL_X_LISTS_CMD: f"{binary} {(dir / "lists.xsh").display()}", DL_X_STUB_LOG: log.display(), DL_ROOT: dir.display()}
  let got = process.capture(process.command_argv(binary, [binary, "main.xsh"] + words, env:))?
  Ran(code: got.status.exit_code() ?? 255, out: got.stdout.decode_lossy(), err: got.stderr.decode_lossy())
}

test mixed_batches_run_in_order_and_print_summaries { |ctx|
  let dir = test.temp_dir(ctx)?
  let log = dir / "order.log"
  stub_profile(dir, 0)
  stub_self(dir, "[]")
  stub_lists(dir)
  let binary = e"DL_XSH"?
  let child = run_main(binary, dir, log, ["download", "alice", "self", "carol", "--no-render"])?
  let err = child.err
  assert child.code == 0, err
  assert "[2/3] self" in err, err
  assert "self → bookmarks/posts.json · 1 posts · media 0/0 downloaded · collection: complete" in err, err
  assert log.read_text()? == "alice --no-render\nself\ncarol --no-render\n"
}

test self_failures_are_reported_after_later_batches { |ctx|
  let dir = test.temp_dir(ctx)?
  let log = dir / "order.log"
  stub_profile(dir, 0)
  stub_self(dir, "[\"Rendering failed: disk full\"]")
  stub_lists(dir)
  let binary = e"DL_XSH"?
  let child = run_main(binary, dir, log, ["download", "self", "alice"])?
  let err = child.err
  assert child.code == 1, err
  assert "x completed with failures:\n  Rendering failed: disk full" in err, err
  assert log.read_text()? == "self\nalice\n"
}

test a_failed_profile_stops_the_run_with_its_status { |ctx|
  let dir = test.temp_dir(ctx)?
  let log = dir / "order.log"
  stub_profile(dir, 3)
  stub_self(dir, "[]")
  stub_lists(dir)
  let binary = e"DL_XSH"?
  let child = run_main(binary, dir, log, ["download", "alice", "self"])?
  assert child.code == 3, child.err
  assert log.read_text()? == "alice\n"
}

test lists_prints_the_saved_counts { |ctx|
  let dir = test.temp_dir(ctx)?
  let log = dir / "order.log"
  stub_profile(dir, 0)
  stub_self(dir, "[]")
  stub_lists(dir)
  let binary = e"DL_XSH"?
  let child = run_main(binary, dir, log, ["lists"])?
  assert child.code == 0, child.err
  assert child.out == "social-2026-11-25/following.json 2 users · followers.json 3 users · Following:complete, Followers:complete\n", child.out
}
