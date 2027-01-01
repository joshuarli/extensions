use browser
use cli_args
use layout
use support

proc options(argv: List[Str]) -> Result[cli_args.Options, Error] {
  let parsed = cli_args.parse(argv)?
  assert parsed.mode == "run", parsed.mode
  let found = parsed.options
  if found == null { fail "missing options" }
  found
}

test help_version_and_retired_commands_exit_with_two { |ctx|
  let dir = test.temp_dir(ctx)?
  let help = support.run_fast(ctx, ["--help"])?
  assert help.code == 0, help.err
  assert "dl ig <command>" in help.out
  assert "--refresh" not in help.out and "--dry-run" not in help.out
  assert "\n  follow " not in help.out and "\n  follow\n" not in help.out and "\n  get-post" not in help.out
  let sub_help = support.run_fast(ctx, ["scan", "--help"])?
  assert sub_help.code == 0 and "dl ig <command>" in sub_help.out
  let version = support.run_fast(ctx, ["--version"])?
  assert version.code == 0 and version.out == "instagram-archive 0.1.0\n", version.out
  for pair in [
    {words: ["follow", "@fixture"], says: "Unknown command \"follow\""},
    {words: ["get-post", "fixture"], says: "Unknown command \"get-post\""},
    {words: ["following", "--refresh"], says: "Unknown option: --refresh"},
    {words: ["build", "--dry-run"], says: "Unknown option: --dry-run"},
  ] {
    let out = dir / ("out-" + pair.words[0] + "-" + pair.words[1])
    let ran = support.run_fast(ctx, [@pair.words, "--out", out.display()])?
    assert ran.code == 2, ran.err
    assert ran.out == ""
    assert pair.says in ran.err, ran.err
    assert !out.exists()?
  }
}

test post_url_and_shortcode_parse_to_post_command {
  let by_url = options(["https://www.instagram.com/p/Cx9zKq2AbCd/"])?
  assert by_url.command == "post"
  assert by_url.targets == ["Cx9zKq2AbCd"]
  assert by_url.collection == "post"
  let by_reel = options(["https://instagram.com/reel/Cx9zKq2AbCd?igsh=1"]) ?
  assert by_reel.targets == ["Cx9zKq2AbCd"]
  let bare = options(["Cx9zKq2AbCd"])?
  assert bare.targets == ["Cx9zKq2AbCd"]
  assert cli_args.post_shortcode("https://example.com/p/Cx9zKq2AbCd/") == null
  assert cli_args.post_shortcode("https://www.instagram.com/Cx9zKq2AbCd/") == null
  assert cli_args.post_shortcode("short") == null
}

test post_rejects_extra_positional {
  assert cli_args.parse(["Cx9zKq2AbCd", "other"]) is Err(_)
  assert cli_args.parse(["Cx9zKq2AbCd", "--bogus"]) is Err(_)
}

test options_defaults_and_validation {
  let base = options(["get", "@alice", "--out", "/archive"])?
  assert base.command == "get" and base.collection == "profile"
  assert base.pause_ms == 1500 and base.max_media_bytes == 536870912
  assert base.media_dir == "media" and base.limit == null and !base.resume
  assert base.targets == ["@alice"] and base.out_text == "/archive"
  let zero = options(["get", "@alice", "--pause-ms", "0"])?
  assert zero.pause_ms == 0
  let number_style = options(["get", "@alice", "--pause-ms", "1e3"])?
  assert number_style.pause_ms == 1000
  for argv in [
    ["get", "@alice", "--pause-ms", "-1"],
    ["get", "@alice", "--pause-ms", "1.5"],
    ["get", "@alice", "--limit", "0"],
    ["get", "@alice", "--limit=-2"],
    ["get", "@alice", "--jobs", "2"],
    ["get", "@alice", "--max-media-size", "big"],
    ["get", "@alice", "--max-media-size", "99999999999999G"],
    ["scan", "--saved", "--tagged", "@alice"],
    ["get", "--saved", "--saved"],
    ["get", "--out", "/a", "--out", "/b"],
    ["get", "--out"],
    ["get", "--resume=1"],
    ["get", "@alice", "--media-dir", "/abs"],
    ["get", "@alice", "--media-dir", "a//b"],
    ["get", "@alice", "--media-dir", "a/../b"],
    ["get", "@alice", "--media-dir", "a\\b"],
    ["scan", "--expected-account-id", "id with spaces"],
    ["build", "--expected-account-id", "owner-A"],
    ["compact", "--expected-account-id", "owner-A"],
    ["info", "--expected-account-id", "owner-A"],
  ] {
    match try { cli_args.parse(argv)? } {
      Err(_) => ()
      Ok(_) => fail argv.join(" ")
    }
  }
  let suffix = options(["get", "@alice", "--max-media-size", "1M", "--limit", "2"])?
  assert suffix.max_media_bytes == 1048576 and suffix.limit == 2
  let unlimited = options(["get", "@alice", "--max-media-size", "0"])?
  assert unlimited.max_media_bytes == 0
  let custom = options(["scan", "@alice", "--media-dir", "assets/my media", "--saved", "-resume"])?
  assert custom.collection == "saved" and custom.media_dir == "assets/my media" and custom.resume
  let tagged = options(["update", "--tagged", "@alice"])?
  assert tagged.collection == "tagged" and tagged.targets == ["@alice"]
  let literal = options(["scan", "--", "--odd"])?
  assert literal.targets == ["--odd"]
  for command in cli_args.COMMANDS {
    let parsed = options([command, "--out", "/archive"])?
    assert parsed.command == command
  }
  var too_many: List[Str] = []
  for index in range(65) { too_many += [f"t{index}"] }
  match try { cli_args.parse(["scan", @too_many])? } {
    Err(_) => ()
    Ok(_) => fail "expected positional cap"
  }
}

test expected_account_id_is_admitted_only_for_connected_commands {
  for command in ["scan", "get", "update", "following"] {
    let parsed = options([command, "--expected-account-id=fixture-account"])?
    assert parsed.expected_account_id == "fixture-account"
  }
  for command in ["build", "compact", "info"] {
    match try { cli_args.parse([command, "--expected-account-id", "fixture-account"])? } {
      Err(e) => assert "--expected-account-id applies only" in e.message, e.message
      Ok(_) => fail command
    }
  }
  match try { cli_args.parse(["scan", "--expected-account-id="])? } {
    Err(e) => assert "Missing value" in e.message, e.message
    Ok(_) => fail "empty id accepted"
  }
}

test out_root_environment_rules { |ctx|
  let dir = test.temp_dir(ctx)?
  env ({INSTAGRAM_ARCHIVE_DOWNLOADS: "/tmp/ig-env", DL_ROOT: "", HOME: dir.display()}) {
    let parsed = options(["build"])?
    assert parsed.out_text == "/tmp/ig-env"
  }
  env ({INSTAGRAM_ARCHIVE_DOWNLOADS: "", DL_ROOT: dir.display(), HOME: "/tmp/unused-home"}) {
    let parsed = options(["build"])?
    assert parsed.out_text == f"{dir.display()}/ig"
  }
  env ({INSTAGRAM_ARCHIVE_DOWNLOADS: "", DL_ROOT: "", HOME: dir.display()}) {
    let parsed = options(["build"])?
    assert parsed.out_text == f"{dir.display()}/.local/share/dl/ig"
  }
}

test browser_endpoint_prefers_the_flag_then_the_environment {
  env ({INSTAGRAM_ARCHIVE_CDP_URL: "http://127.0.0.1:9333", INSTAGRAM_ARCHIVE_BACKEND: "helium"}) {
    assert browser.endpoint(null, null, null)? == "http://127.0.0.1:9333"
    assert browser.endpoint("bctl", null, null)? == "http://127.0.0.1:9333"
    assert browser.endpoint(null, null, "http://127.0.0.1:9444")? == "http://127.0.0.1:9444"
    let unknown = try { browser.endpoint("other", null, null)? }
    assert unknown is Err(_)
  }
}

test media_sizes_and_target_names {
  assert cli_args.size("0")? == 0
  assert cli_args.size("12")? == 12
  assert cli_args.size("3k")? == 3072
  assert cli_args.size("2MB")? == 2097152
  assert cli_args.size("1g")? == 1073741824
  for text in ["", "-1", "1.5M", "MB", "99999999999999G"] {
    assert cli_args.size(text) is Err(_), text
  }
  let tagged = layout.collection_target("@alice", "tagged")?
  assert tagged["key"] == "alice-tagged" and tagged["kind"] == "tagged" and tagged["username"] == "alice"
  let profile = layout.collection_target("@alice", "profile")?
  assert profile["key"] == "alice"
  let saved = layout.collection_target("@alice", "saved")?
  assert saved["key"] == "alice-saved" and saved["username"] == "alice"
  let own_saved = layout.collection_target(null, "saved")?
  assert own_saved["key"] == "account-saved" and own_saved["username"] == null
  assert layout.stored_target("account-saved", "saved")["username"] == null
  assert layout.stored_target("alice-saved", "saved")["username"] == "alice"
  assert layout.stored_target("alice-tagged", "tagged")["username"] == "alice"
  assert layout.stored_target("alice", "profile")["username"] == "alice"
  match try { layout.collection_target("", "profile")? } {
    Err(e) => assert "A profile target is required" in e.message, e.message
    Ok(_) => fail "expected profile target error"
  }
}
