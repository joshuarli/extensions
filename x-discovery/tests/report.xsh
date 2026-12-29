test offline_report_command { |ctx|
  let root = path.absolute(ctx.file)?.parent().parent().parent()
  let work = test.temp_dir(ctx)?
  let db = sqlite.open(work / "discovery.db")?
  let _ = db.execute("CREATE TABLE runs (started_at TEXT, stop_reason TEXT)")?
  let _ = db.execute("INSERT INTO runs VALUES ('2026-01-01', 'budget')")?
  db.close()
  (work / "accounts.json").write((root / "x-discovery/fixtures/report-accounts.json").read_text()?)
  let xsh = root / "xsh/run"
  let script = root / "x-discovery/main.xsh"
  let command = process.command_argv(xsh, [xsh.display(), script.display(), "report", "--out", work.display()], env: {XSH_MODULE_PATH: (root / "x-discovery").display()})
  let got = process.capture(command)?
  assert got.status.exit_code()? == 0
  assert got.stdout.decode_lossy() == "# Arthouse discovery\n\nRuns: 1. Latest stop reason: budget.\n\n## @dave (900)\nRole: author. Relevant posts: 1/2. Resource links: 1. Uncertainty: thin.\nexample reason\n- https://x.com/dave/status/1 — score 4: criterion mubi\n- link: https://mega.nz/file/one\n"
  let fractional = (work / "accounts.json").read_text()?.replace("\"score\":4", with: "\"score\":4.5")
  (work / "accounts.json").write(fractional)
  let custom = process.capture(command)?
  assert custom.status.exit_code()? == 0
  assert custom.stdout.decode_lossy() == got.stdout.decode_lossy().replace("score 4:", with: "score 4.5:")
  (work / "accounts.json").write("[{\"handle\":\"incomplete\"}]")
  let invalid = process.capture(command)?
  assert invalid.status.exit_code()? == 0
  assert invalid.stdout.decode_lossy() == "# Arthouse discovery\n\nRuns: 1. Latest stop reason: budget.\n"
}
