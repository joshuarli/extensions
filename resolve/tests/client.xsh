use support

## The example ad link used only by replay tests; it is a placeholder,
## never a live destination, and never the user's real target.
const LINK = "https://speedy-links.example/s?abc123"
const RESULT = "https://example.com/destination"

test resolved_submission_prints_the_result_once { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  support.route_state(scenario, "resolved", RESULT)?
  let ran = support.run_scenario(ctx, scenario, [LINK])?
  assert ran.code == 0, ran.err
  assert ran.out == RESULT + "\n", ran.out
  assert ran.err == "", ran.err
  let lines = support.request_lines(scenario)?
  assert "navigate https://bypass.vip/" in lines
  assert "evaluate submit" in lines
  assert f"link \"{LINK}\"" in lines.join("\n")
}

test error_submission_reports_the_page_message { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  support.route_state(scenario, "error", null, "Unsupported link.")?
  let ran = support.run_scenario(ctx, scenario, [LINK])?
  assert ran.code == 1, ran.out
  assert "Unsupported link." in ran.err, ran.err
  assert ran.out == ""
  let lines = support.request_lines(scenario)?
  assert "reveal" not in lines
}

test pending_submission_reveals_the_submitting_tab_and_resumes_after_handoff { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  support.route_state(scenario, "pending", RESULT)?
  let fake_omp = dir / "fake-omp"
  fake_omp.write("#!/bin/sh\necho '{\"points\": [{\"x\": 100, \"y\": 200}]}'\n")?
  fake_omp.chmod(0o755)?
  let script = r"""xsh=$1
knobs=$2
shift 2
scenario=$RESOLVE_TEST_SCENARIO
"$xsh" "$knobs" "$@" > "$scenario/stdout" 2> "$scenario/stderr" &
pid=$!
i=0
while [ "$i" -lt 200 ]; do
  if grep -q "^click " "$scenario/requests" 2>/dev/null; then break; fi
  sleep 0.1
  i=$((i+1))
done
# The vision click landed; the challenge clears for the next poll.
printf '%s' 'https://example.com/destination' > "$scenario/result"
touch "$scenario/clear"
wait "$pid"
code=$?
printf 'exit=%s\n' "$code" > "$scenario/code"
cat "$scenario/stdout"
cat "$scenario/stderr" >&2
"""
  let ran = support.run_with_human(ctx, scenario, [LINK], script, {RESOLVE_OMP: fake_omp.display(), RESOLVE_TEST_CHALLENGE_WAIT: "10000"})?
  assert ran.code == 0, ran.err
  assert ran.out == RESULT + "\n", ran.out
  assert (scenario / "code").read_text()?.trim() == "exit=0", ran.out
  assert "Bypass.vip is showing a challenge. Solving it with the vision model;" in ran.err, ran.err
  let lines = support.request_lines(scenario)?
  assert "reveal" in lines
  assert "hide" not in lines
}

test pending_submission_times_out_without_a_human { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  support.route_state(scenario, "pending")?
  let ran = support.run_scenario(ctx, scenario, [LINK], {RESOLVE_TEST_CHALLENGE_WAIT: "50", RESOLVE_NO_VISION: "1"})?
  assert ran.code == 1, ran.out
  assert "Bypass.vip still waits on a challenge." in ran.err, ran.err
  assert ran.out == ""
  let lines = support.request_lines(scenario)?
  assert "reveal" in lines
  assert "hide" not in lines
}

test input_link_is_never_echoed_on_stderr { |ctx|
  let dir = test.temp_dir(ctx)?
  let scenario = dir / "scenario"
  support.route_state(scenario, "resolved", RESULT)?
  let ran = support.run_scenario(ctx, scenario, [LINK])?
  assert ran.code == 0, ran.err
  assert LINK not in ran.err
}
