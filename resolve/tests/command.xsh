use command
use support

test help_and_version_flags_print_and_exit_zero { |ctx|
  let help = support.run_script(ctx, (support.home_of(ctx)?) / "fixtures/fast.xsh", ["--help"])?
  assert help.code == 0, help.err
  assert help.out.starts_with("dl resolve — bypass an ad link through bypass.vip and print the resolved URL\n"), help.out
  assert "  --cdp-url URL" in help.out
  let bare = support.run_script(ctx, (support.home_of(ctx)?) / "fixtures/fast.xsh", [])?
  assert bare.code == 0 and bare.out == help.out
  let version = support.run_script(ctx, (support.home_of(ctx)?) / "fixtures/fast.xsh", ["--version"])?
  assert version.code == 0 and version.out == "dl-resolve 0.1.0\n", version.out
}

test unknown_options_and_bad_links_exit_two { |ctx|
  let home = support.home_of(ctx)?
  let script = home / "fixtures/fast.xsh"
  for words in [["--wat"], ["https://example.com", "--backend"], ["notaurl"], ["ftp://example.com/x"], ["https://example.com", "extra"]] {
    let ran = support.run_script(ctx, script, words)?
    assert ran.code == 2, words.join(" ")
    assert "Usage:" in ran.err, words.join(" ")
    assert "notaurl" not in ran.err and "ftp://" not in ran.err, ran.err
  }
  let bad_backend = support.run_script(ctx, script, ["https://example.com", "--backend", "x"])?
  assert bad_backend.code == 1, bad_backend.out
  assert "Unknown backend" in bad_backend.err
}

test parse_argv_keeps_options_and_defaults {
  let parsed = command.parse_argv(["https://example.com/ad?x=1"])?
  assert parsed.kind == "run"
  let options = parsed.options ?? command.Options(link: "", backend: null, cdp_url: null)
  assert options.link == "https://example.com/ad?x=1" and options.backend == null and options.cdp_url == null
  let chosen = command.parse_argv(["--cdp-url=http://127.0.0.1:9333", "https://example.com/ad", "--backend", "helium"])?
  let selected = chosen.options ?? options
  assert selected.cdp_url == "http://127.0.0.1:9333" and selected.backend == "helium"
  let repeated = match command.parse_argv(["--backend", "helium", "--backend=helium", "https://example.com"]) {
    Ok(_) => "ok"
    Err(error) => error.message
  }
  assert "Repeated option: --backend" in repeated
}
