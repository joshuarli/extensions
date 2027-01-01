use command

type Ran = {code: Int, out: Str, err: Str}

proc home_of(ctx: TestContext) -> Result[Path, Error] { path.absolute(ctx.file)?.parent().parent() }

proc run_cli(ctx: TestContext, words: List[Str], extra: Map[Str] = {}, script: Str = "fast.xsh") -> Result[Ran, Error] {
  let home = home_of(ctx)?
  let xsh = home.parent() / "xsh/run"
  var environment: Map[Bytes] = {}
  environment = environment.set("XSH_MODULE_PATH", bytes.from_text(home.display()))
  for {key, value} in extra { environment = environment.set(key, bytes.from_text(value)) }
  let argv = [xsh.display(), (home / "fixtures" / script).display(), @words]
  let got = process.capture(process.command_argv(xsh, argv, env: environment))?
  Ran(code: got.status.exit_code() ?? 255, out: got.stdout.decode_lossy(), err: got.stderr.decode_lossy())
}

proc usage_error(argv: List[Str]) -> Result[Str, Error] {
  match command.parse_argv(argv) {
    Ok(_) => fail f"expected usage error for {argv.join(" ")}"
    Err(error) => Ok(error.message)
  }
}

test help_and_version_flags_print_and_exit_zero { |ctx|
  let help = run_cli(ctx, ["--help"])?
  assert help.code == 0, help.err
  assert help.out.starts_with("dl letterboxd — save public Letterboxd film metadata\n"), help.out
  assert "  --slugs-file FILE" in help.out
  assert "SIGINT, SIGTERM, SIGHUP, and SIGQUIT stop after the current film." in help.out
  let bare_help = run_cli(ctx, ["-h"])?
  assert bare_help.code == 0 and bare_help.out == help.out
  let films_help = run_cli(ctx, ["films", "--help"])?
  assert films_help.code == 0 and films_help.out == help.out
  let version = run_cli(ctx, ["--version"])?
  assert version.code == 0 and version.out == "letterboxd-archive 0.1.0 (git unbuilt)\n", version.out
  let short = run_cli(ctx, ["films", "-v"])?
  assert short.code == 0 and short.out == version.out
  let bare = run_cli(ctx, [])?
  assert bare.code == 0 and bare.out == help.out
}

test build_revision_must_be_a_git_revision_or_unbuilt { |ctx|
  let bad = run_cli(ctx, ["--version"], {LETTERBOXD_BUILD_REVISION: "nope"})?
  assert bad.code == 1 and "LETTERBOXD_BUILD_REVISION must be a Git revision." in bad.err, bad.err
  let good = run_cli(ctx, ["--version"], {LETTERBOXD_BUILD_REVISION: "abc1234"})?
  assert good.code == 0 and good.out == "letterboxd-archive 0.1.0 (git abc1234)\n", good.out
}

test unknown_commands_and_unexpected_arguments_exit_two { |ctx|
  let unknown = run_cli(ctx, ["nope"])?
  assert unknown.code == 2 and "Unknown command \"nope\"." in unknown.err, unknown.err
  let extra = run_cli(ctx, ["films", "extra"])?
  assert extra.code == 2 and "Unexpected argument: extra" in extra.err, extra.err
  let option = run_cli(ctx, ["films", "--wat"])?
  assert option.code == 2 and "Unknown option: --wat" in option.err, option.err
  let missing = run_cli(ctx, ["films", "--year"])?
  assert missing.code == 2 and "Missing value for --year" in missing.err, missing.err
  let flag_value = run_cli(ctx, ["films", "--all=true"])?
  assert flag_value.code == 2 and "Option --all does not take a value" in flag_value.err, flag_value.err
  let repeated = run_cli(ctx, ["films", "--year", "2025", "--year=2024"])?
  assert repeated.code == 2 and "Repeated option: --year" in repeated.err, repeated.err
  assert "dl letterboxd films [options]" in missing.err
}

test each_option_parses_with_its_default_and_overrides {
  let parsed = command.parse_argv(["films"])?
  assert parsed.kind == "run"
  let options = parsed.options ?? command.Options(year: 2025, month: 1, all_years: false, slugs_file: null, slugs: null, out_root: "", pause_ms: 250, concurrency: 4, rate: 0, cdp_url: null)
  assert options.year == 2025 and options.month == 1
  assert options.pause_ms == 250 and options.concurrency == 4 and options.rate == 0
  assert !options.all_years and options.slugs_file == null and options.cdp_url == null
  let full = command.parse_argv([
    "films", "--year=2024", "--month", "2", "--out", "/tmp/out", "--pause-ms=0", "--rate", "12",
    "--concurrency", "6", "--cdp-url", "http://127.0.0.1:9999",
  ])?
  let chosen = full.options ?? options
  assert chosen.year == 2024 and chosen.month == 2 and chosen.out_root == "/tmp/out"
  assert chosen.pause_ms == 0 and chosen.rate == 12 and chosen.concurrency == 6
  assert chosen.cdp_url == "http://127.0.0.1:9999"
  let slugged = command.parse_argv(["films", "--slugs-file", "/tmp/slugs.txt"])?
  assert (slugged.options ?? options).slugs_file == "/tmp/slugs.txt"
  let all = command.parse_argv(["films", "--all"])?
  assert (all.options ?? options).all_years
  let single_dash = command.parse_argv(["films", "-year", "2020"])?
  assert (single_dash.options ?? options).year == 2020
  let defaults = env ({DL_ROOT: "/tmp/dl-root"}) {
    let got = command.parse_argv(["films"])?
    (got.options ?? options).out_root
  }?
  assert defaults == "/tmp/dl-root/letterboxd", defaults
}

test option_ranges_and_combinations_are_rejected {
  let cases = [
    ["films", "--all", "--year", "2025"],
    ["films", "--all", "--month=1"],
    ["films", "--slugs-file", "/tmp/slugs.txt", "--all"],
    ["films", "--slugs-file", "/tmp/slugs.txt", "--year", "2025"],
    ["films", "--slugs-file", "/tmp/slugs.txt", "--month", "3"],
    ["films", "--year", "1869"],
    ["films", "--year=3001"],
    ["films", "--month", "0"],
    ["films", "--month", "13"],
    ["films", "--pause-ms", "-1"],
    ["films", "--pause-ms", "60001"],
    ["films", "--concurrency", "0"],
    ["films", "--concurrency", "17"],
    ["films", "--rate", "-1"],
    ["films", "--rate", "101"],
    ["films", "--pause-ms", "1.5"],
    ["films", "--year", "abc"],
  ]
  for argv in cases {
    let message = usage_error(argv)?
    assert "Usage:" in message, argv.join(" ")
  }
  assert "--all cannot be combined with --year or --month." in usage_error(["films", "--all", "--year", "2025"])?
  assert "--slugs-file cannot be combined with --all, --year or --month." in usage_error(["films", "--slugs-file", "x", "--all"])?
  assert "--year must be between 1870 and 3000." in usage_error(["films", "--year", "1869"])?
  assert "--pause-ms must be an integer." in usage_error(["films", "--pause-ms", "1.5"])?
}

test single_film_url_and_slug_parse_to_one_slug {
  let by_url = command.parse_argv(["https://letterboxd.com/film/companion-2025/"])?
  assert by_url.kind == "run"
  assert (by_url.options ?? command.Options(year: 2025, month: 1, all_years: false, slugs_file: null, slugs: null, out_root: "", pause_ms: 250, concurrency: 4, rate: 0, cdp_url: null)).slugs == ["companion-2025"]
  let by_slug = command.parse_argv(["companion-2025", "--out", "/tmp/out"])?
  assert (by_slug.options ?? by_url.options ?? command.Options(year: 2025, month: 1, all_years: false, slugs_file: null, slugs: null, out_root: "", pause_ms: 250, concurrency: 4, rate: 0, cdp_url: null)).slugs == ["companion-2025"]
  assert command.single_film_slug("https://example.com/film/companion-2025/")? == null
  assert command.single_film_slug("https://letterboxd.com/companion-2025/")? == null
  assert command.single_film_slug("../etc")? == null
  assert "--all cannot be combined" not in (usage_error(["companion-2025", "--all"]) ?? "")
}

test single_film_rejects_crawl_options {
  assert "A single film cannot be combined" in (usage_error(["companion-2025", "--year", "2025"]) ?? "")
  assert "A single film cannot be combined" in (usage_error(["companion-2025", "--slugs-file", "x"]) ?? "")
  assert "Unexpected argument" in (usage_error(["companion-2025", "extra"]) ?? "")
}

test slug_list_ignores_blanks_and_comments_and_dedupes_case_insensitively {
  let slugs = command.parse_slug_list("# missing films\nheathers-the-musical\n\n heel-2025 \nHeathers-The-Musical\n")?
  assert slugs == ["heathers-the-musical", "heel-2025"], slugs.join(",")
  let invalid = match command.parse_slug_list("heathers-the-musical\n../films/year/2025\n") {
    Ok(_) => { fail "expected invalid slug" }
    Err(error) => error.message
  }
  assert "Invalid film slug \"../films/year/2025\" in slug list." in invalid
  assert "Usage:" in invalid
}
