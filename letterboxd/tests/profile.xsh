use profile

const FAKE_BROWSER = r"""#!/bin/sh
profile=""
for arg in "$@"; do
  case "$arg" in
    --user-data-dir=*) profile=${arg#--user-data-dir=} ;;
  esac
done
printf 'launch\n' >> "$profile/launches"
node -e 'const http = require("node:http"); const fs = require("node:fs"); let n = 0; const server = http.createServer((request, response) => { response.end("ok"); n += 1; if (n >= 2) server.close(); }); server.listen(0, "127.0.0.1", () => { fs.writeFileSync(process.argv[1] + "/DevToolsActivePort", String(server.address().port) + "\n"); });' "$profile" >> "$profile/server.log" 2>&1 &
exit 0
"""

test profile_directory_uses_xdg_state_home_or_home { |ctx|
  let from_home = env ({HOME: "/tmp/letterboxd-home", XDG_STATE_HOME: ""}) {
    profile.profile_dir("letterboxd")?
  }?
  assert from_home.display() == "/tmp/letterboxd-home/.local/state/dl/browser-profiles/letterboxd", from_home.display()
  let from_xdg = env ({HOME: "/tmp/letterboxd-home", XDG_STATE_HOME: "/tmp/letterboxd-state"}) {
    profile.profile_dir("letterboxd")?
  }?
  assert from_xdg.display() == "/tmp/letterboxd-state/dl/browser-profiles/letterboxd", from_xdg.display()
  let custom = env ({XDG_STATE_HOME: "/tmp/letterboxd-state"}) {
    profile.profile_dir("example")?
  }?
  assert custom.display() == "/tmp/letterboxd-state/dl/browser-profiles/example"
}

test active_port_reads_devtools_active_port_and_rejects_bad_values { |ctx|
  let dir = test.temp_dir(ctx)?
  assert profile.active_port(dir)? == null
  (dir / "DevToolsActivePort").write("9222\n/devtools/browser/abc\n")?
  assert profile.active_port(dir)? == 9222
  (dir / "DevToolsActivePort").write("not-a-port\n")?
  assert profile.active_port(dir)? == null
  (dir / "DevToolsActivePort").write("70000\n")?
  assert profile.active_port(dir)? == null
  (dir / "DevToolsActivePort").write("0\n")?
  assert profile.active_port(dir)? == null
}

test launch_argv_uses_the_dedicated_profile_and_ephemeral_port {
  let argv = profile.launch_argv("/Applications/Helium.app/Contents/MacOS/Helium", fp"/tmp/profile")
  assert argv == [
    "/Applications/Helium.app/Contents/MacOS/Helium",
    "--user-data-dir=/tmp/profile",
    "--remote-debugging-port=0",
    "--no-first-run",
    "--no-default-browser-check",
    "--use-mock-keychain",
    "about:blank",
  ], argv.join(" ")
}

test first_executable_picks_the_first_runnable_candidate { |ctx|
  let dir = test.temp_dir(ctx)?
  let script = dir / "browser"
  script.write("#!/bin/sh\nexit 0\n")?
  script.chmod(0o755)?
  assert profile.first_executable([(dir / "missing").display(), script.display()])? == script.display()
  assert profile.first_executable([(dir / "missing").display()])? == null
}

test ensure_reuses_a_running_profile_browser_and_starts_one_when_absent { |ctx|
  let dir = test.temp_dir(ctx)?
  let profile_path = dir / "profile"
  profile_path.mkdir()?
  let script = dir / "fake-browser"
  script.write(FAKE_BROWSER)?
  script.chmod(0o755)?
  let first = profile.ensure(null, profile_path, 0, [script.display()], 10000, 50)?
  assert first.starts_with("http://127.0.0.1:"), first
  let second = profile.ensure(null, profile_path, 0, [script.display()], 10000, 50)?
  assert second == first, second
  assert (profile_path / "launches").read_text()? == "launch\n"
  assert profile.active_port(profile_path)? != null
  let missing_dir = dir / "empty-profile"
  missing_dir.mkdir()?
  let message = match profile.ensure(null, missing_dir, 0, [], 1000, 50) {
    Ok(_) => { fail "expected missing browser error" }
    Err(error) => error.message
  }
  assert message.starts_with("No Chromium browser found."), message
}

test ensure_times_out_when_the_launched_browser_never_answers { |ctx|
  let dir = test.temp_dir(ctx)?
  let profile_path = dir / "profile"
  profile_path.mkdir()?
  let script = dir / "silent-browser"
  script.write("#!/bin/sh\nexit 0\n")?
  script.chmod(0o755)?
  let message = match profile.ensure(null, profile_path, 0, [script.display()], 300, 50) {
    Ok(_) => { fail "expected launch timeout" }
    Err(error) => error.message
  }
  assert "did not open a debugging port" in message, message
}
